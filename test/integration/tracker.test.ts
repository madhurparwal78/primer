import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { questionGenJob } from "@/lib/question-gen";
import { GET as testsGet, POST as testsPost } from "@/app/api/tests/route";
import { GET as testGet } from "@/app/api/tests/[id]/route";
import { POST as submitRoute } from "@/app/api/tests/[id]/submit/route";
import { GET as genGet, POST as genPost } from "@/app/api/goals/[id]/questions/generate/route";
import { POST as appsPost } from "@/app/api/applications/route";
import { PATCH as appPatch } from "@/app/api/applications/[id]/route";
import { GET as eventsGet } from "@/app/api/applications/[id]/events/route";
import { POST as markApplied } from "@/app/api/applications/[id]/mark-applied/route";
import { GET as dashboardGet } from "@/app/api/dashboard/route";
import { RESUME } from "../unit/resume.test";
import type { ApplicationEvent, Dashboard, JobApplication, TestAttempt, TestAttemptSummary } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

const TAG = "ztracker";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie } });
const send = (cookie: string, body: unknown, method = "POST") =>
  new Request("http://localhost:3000/x", { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let learnGoal = "";
let interviewGoal = "";
let thinGoal = "";

/** A goal with `n` items over the given topics, each with one MCQ (answer index 1). */
async function seedGoal(userId: string, title: string, topics: string[], n: number, kind = "learn"): Promise<string> {
  const [{ id }] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, kind, topics) VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, title, kind, JSON.stringify(topics.map((name, order) => ({ name, order, phrases: [] })))]);
  for (let i = 0; i < n; i++) {
    const topic = topics[i % topics.length];
    const [{ id: item }] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, summary, source) VALUES ('article', $1, $2, $3, 'fixture') RETURNING id`,
      [`https://${TAG}.test/${id}/${i}`, `${topic} item ${i}`, `${topic} explained: consensus protocols replicate state with quorums and leaders, item ${i}.`]);
    await q(`INSERT INTO goal_items (goal_id, item_id, relevance, topic) VALUES ($1, $2, $3, $4)`, [id, item, 0.9 - i / 100, topic]);
    if (i < n - 2) { // the last two items have no quiz: the top-up fills them
      await q(`INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation) VALUES ($1, $2, $3, 1, 'because')`,
        [item, `Question ${i} about ${topic}?`, ["wrong", "right", "other"]]);
    }
  }
  return id;
}

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  await saveResume(A.id, RESUME);
  learnGoal = await seedGoal(A.id, "Learn consensus", ["Paxos", "Raft", "Quorums"], 12);
  thinGoal = await seedGoal(A.id, "Thin goal", ["Only"], 4);
  interviewGoal = await seedGoal(A.id, "Interview prep: Backend", ["Kafka"], 3, "interview");
  for (const [i, topic] of ["Kafka", "Behavioral", "Kafka", "Your resume", "Kafka", "Role and company"].entries()) {
    await q(`INSERT INTO interview_questions (user_id, goal_id, ord, category, topic, question, answer_outline) VALUES ($1, $2, $3, 'technical', $4, $5, $6)`,
      [A.id, interviewGoal, i, topic, `Interview question ${i}?`, ["Define it", "Give an example"]]);
  }
});
afterAll(async () => {
  for (const u of [A, B]) {
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://${TAG}.test/%`]);
  await stopBoss();
  await pool.end();
});

describe("tests", () => {
  let attempt: TestAttempt;
  it("validates, owns the goal, and needs 5 questions", async () => {
    expect((await testsPost(send("", { goalId: learnGoal, kind: "topic", count: 5, durationMin: 5 }))).status).toBe(401);
    expect((await testsPost(send(A.cookie, { goalId: learnGoal, kind: "topic", count: 4, durationMin: 5 }))).status).toBe(400);
    expect((await testsPost(send(A.cookie, { goalId: learnGoal, kind: "topic", count: 5, durationMin: 200 }))).status).toBe(400);
    expect((await testsPost(send(B.cookie, { goalId: learnGoal, kind: "topic", count: 5, durationMin: 5 }))).status).toBe(404);
    const thin = await testsPost(send(A.cookie, { goalId: thinGoal, kind: "topic", count: 5, durationMin: 5 }));
    expect(thin.status).toBe(422);
    expect(await thin.json()).toMatchObject({ code: "not_enough_questions", available: 2 });
    // A learning goal has no interview questions.
    expect((await testsPost(send(A.cookie, { goalId: learnGoal, kind: "interview", count: 5, durationMin: 5 }))).status).toBe(422);
  });

  it("creates a balanced topic test without answers", async () => {
    const res = await testsPost(send(A.cookie, { goalId: learnGoal, kind: "topic", count: 6, durationMin: 10 }));
    expect(res.status).toBe(201);
    attempt = (await res.json()).attempt;
    expect(attempt).toMatchObject({ goalId: learnGoal, kind: "topic", durationSec: 600, submittedAt: null, score: null, overtime: false });
    expect(attempt.questions).toHaveLength(6);
    const perTopic = new Map<string, number>();
    for (const x of attempt.questions) perTopic.set(x.topic, (perTopic.get(x.topic) ?? 0) + 1);
    expect([...perTopic.values()]).toEqual([2, 2, 2]);
    for (const x of attempt.questions) {
      expect(x).toMatchObject({ type: "mcq", source: "quiz" });
      expect(x).not.toHaveProperty("answerIndex");
      expect(x).not.toHaveProperty("explanation");
    }
    const again = await (await testGet(get(A.cookie), ctx(attempt.id))).json();
    expect(again.attempt.questions[0]).not.toHaveProperty("answerIndex");
    expect((await testGet(get(B.cookie), ctx(attempt.id))).status).toBe(404);
  });

  it("submit grades, reveals answers, feeds mastery; twice = 409; another user = 404", async () => {
    const [q0, q1, q2] = attempt.questions;
    const answers = [{ questionId: q0.id, choiceIndex: 1 }, { questionId: q1.id, choiceIndex: 1 }, { questionId: q2.id, choiceIndex: 0 }];
    expect((await submitRoute(send(B.cookie, { answers }), ctx(attempt.id))).status).toBe(404);
    const res = await submitRoute(send(A.cookie, { answers }), ctx(attempt.id));
    expect(res.status).toBe(200);
    const done: TestAttempt = (await res.json()).attempt;
    expect(done.score).toBe(33); // 2 of 6
    expect(done.overtime).toBe(false);
    expect(done.submittedAt).toBeTruthy();
    expect(done.questions[0]).toMatchObject({ answerIndex: 1, explanation: "because", choiceIndex: 1, credit: 1 });
    expect(done.questions[3]).toMatchObject({ choiceIndex: null, credit: 0 });
    expect(done.perTopic.reduce((n, t) => n + t.total, 0)).toBe(6);
    expect(done.perTopic.reduce((n, t) => n + t.correct, 0)).toBe(2);
    const kinds = await q<{ kind: string }>(`SELECT kind FROM interactions WHERE user_id = $1 AND goal_id = $2 ORDER BY kind`, [A.id, learnGoal]);
    expect(kinds.map((k) => k.kind)).toEqual(["quiz_correct", "quiz_correct", "quiz_wrong"]);
    expect((await submitRoute(send(A.cookie, { answers }), ctx(attempt.id))).status).toBe(409);
  });

  it("interview tests use open questions with self-ratings; late submits are flagged", async () => {
    const res = await testsPost(send(A.cookie, { goalId: interviewGoal, kind: "interview", count: 5, durationMin: 5 }));
    expect(res.status).toBe(201);
    const t: TestAttempt = (await res.json()).attempt;
    expect(t.questions.every((x) => x.type === "open" && x.source === "interview" && !("outline" in x))).toBe(true);
    await q(`UPDATE test_attempts SET started_at = now() - interval '6 minutes' WHERE id = $1`, [t.id]);
    const ratings = ["got_it", "partly", "missed", "got_it", "got_it"] as const;
    const done: TestAttempt = (await (await submitRoute(send(A.cookie, { answers: t.questions.map((x, i) => ({ questionId: x.id, selfRating: ratings[i] })) }), ctx(t.id))).json()).attempt;
    expect(done.overtime).toBe(true);
    expect(done.score).toBe(70); // 3.5 / 5
    expect(done.questions[0].outline).toEqual(["Define it", "Give an example"]);
    const kinds = await q<{ kind: string; n: number }>(
      `SELECT kind, count(*)::int AS n FROM interactions WHERE user_id = $1 AND goal_id = $2 AND question_id IS NOT NULL GROUP BY kind ORDER BY kind`, [A.id, interviewGoal]);
    expect(kinds).toEqual([{ kind: "confident", n: 3 }, { kind: "practice_again", n: 2 }]);
    // mixed: MCQs and open questions together.
    const mixed: TestAttempt = (await (await testsPost(send(A.cookie, { goalId: interviewGoal, kind: "mixed", count: 7, durationMin: 5 }))).json()).attempt;
    expect(new Set(mixed.questions.map((x) => x.type))).toEqual(new Set(["mcq", "open"]));
  });

  it("lists summaries per goal", async () => {
    const all: TestAttemptSummary[] = (await (await testsGet(get(A.cookie))).json()).attempts;
    expect(all).toHaveLength(3);
    expect(all[0]).not.toHaveProperty("questions");
    const one: TestAttemptSummary[] = (await (await testsGet(get(A.cookie, `http://localhost:3000/x?goalId=${learnGoal}`))).json()).attempts;
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ questionCount: 6, score: 33 });
    expect((await (await testsGet(get(B.cookie))).json()).attempts).toEqual([]);
  });

  it("question top-up: 202, worker stores grounded MCQs only, owner-only", async () => {
    expect((await genPost(send(B.cookie, {}), ctx(learnGoal))).status).toBe(404);
    const res = await genPost(send(A.cookie, {}), ctx(learnGoal));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    await questionGenJob.process(id);
    const status = await (await genGet(get(A.cookie), ctx(learnGoal))).json();
    expect(status).toMatchObject({ status: "ready", added: 1 }); // 2 quiz-less items; the mock's last answer is ungrounded
    const [{ n }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id WHERE gi.goal_id = $1 AND qq.generated`, [learnGoal]);
    expect(n).toBe(1);
  });
});

describe("applications: follow-ups, interviews, events", () => {
  let app: JobApplication;
  it("records created, status, note and interview events; follow-up follows status", async () => {
    app = (await (await appsPost(send(A.cookie, { company: "Acme", role: "Engineer" }))).json()).application;
    expect(app).toMatchObject({ status: "saved", followUpAt: null, interviewAt: null });
    let r = await (await appPatch(send(A.cookie, { status: "applied" }, "PATCH"), ctx(app.id))).json();
    expect(r.application.appliedAt).toBeTruthy();
    const days = (Date.parse(r.application.followUpAt) - Date.parse(r.application.appliedAt)) / 86_400_000;
    expect(days).toBeCloseTo(7, 5);
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    r = await (await appPatch(send(A.cookie, { status: "interviewing", interviewAt: at, notes: "Recruiter call went well" }, "PATCH"), ctx(app.id))).json();
    expect(r.application).toMatchObject({ status: "interviewing", followUpAt: null });
    expect(Date.parse(r.application.interviewAt)).toBe(Date.parse(at));
    expect((await appPatch(send(A.cookie, { interviewAt: "tomorrow" }, "PATCH"), ctx(app.id))).status).toBe(400);
    // Explicit followUpAt wins.
    const fu = new Date(Date.now() + 86_400_000).toISOString();
    r = await (await appPatch(send(A.cookie, { followUpAt: fu }, "PATCH"), ctx(app.id))).json();
    expect(Date.parse(r.application.followUpAt)).toBe(Date.parse(fu));
    const events: ApplicationEvent[] = (await (await eventsGet(get(A.cookie), ctx(app.id))).json()).events;
    expect(events.map((e) => e.kind)).toEqual(["created", "status", "status", "note", "interview_scheduled"]);
    expect(events[2]).toMatchObject({ fromStatus: "applied", toStatus: "interviewing" });
    expect(events[3].note).toBe("Recruiter call went well");
    expect((await eventsGet(get(B.cookie), ctx(app.id))).status).toBe(404);
  });

  it("mark-applied logs a status event once and schedules a follow-up", async () => {
    const other: JobApplication = (await (await appsPost(send(A.cookie, { company: "Globex", role: "Dev" }))).json()).application;
    const r = await (await markApplied(send(A.cookie, {}), ctx(other.id))).json();
    expect(r.application.followUpAt).toBeTruthy();
    await markApplied(send(A.cookie, {}), ctx(other.id));
    const events: ApplicationEvent[] = (await (await eventsGet(get(A.cookie), ctx(other.id))).json()).events;
    expect(events.map((e) => e.kind)).toEqual(["created", "status"]);
    // Due follow-up for the dashboard.
    await q(`UPDATE applications SET follow_up_at = now() - interval '1 day' WHERE id = $1`, [other.id]);
  });
});

describe("dashboard", () => {
  it("summarizes learning, interview, applications, jobs, resume and tests", async () => {
    expect((await dashboardGet(get(""))).status).toBe(401);
    const t0 = performance.now();
    const d: Dashboard = await (await dashboardGet(get(A.cookie))).json();
    expect(performance.now() - t0).toBeLessThan(1000);
    const learn = d.learning.find((g) => g.goalId === learnGoal)!;
    expect(learn).toMatchObject({ title: "Learn consensus", ready: true, nextTopic: "Paxos", dueReviews: 0 });
    expect(learn.mastery).toBeGreaterThan(0);
    expect(d.learning.find((g) => g.goalId === thinGoal)).toMatchObject({ ready: false, mastery: 0 });
    expect(d.interview).toEqual([{ goalId: interviewGoal, title: "Interview prep: Backend", questions: 6, confident: 3, practiceAgain: 2 }]);
    expect(d.applications.byStatus).toEqual({ saved: 0, applied: 1, interviewing: 1, offer: 0, rejected: 0 });
    expect(d.applications.followUpsDue.map((f) => f.company)).toEqual(["Globex"]);
    expect(d.applications.upcomingInterviews.map((f) => f.company)).toEqual(["Acme"]);
    expect(d.jobs).toEqual({ searches: 0, newMatches: 0, topMatches: [] });
    expect(d.resume).toEqual({ hasResume: true, bullets: { strong: 0, good: 0, weak: 3 } });
    expect(d.tests.latest).toHaveLength(2);
    const empty: Dashboard = await (await dashboardGet(get(B.cookie))).json();
    expect(empty).toMatchObject({ learning: [], interview: [], resume: { hasResume: false }, tests: { latest: [] } });
  });
});
