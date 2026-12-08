import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { saveProfile } from "@/lib/profile";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { runStoryDraft } from "@/lib/stories";
import { runMockScore, MOCK_DAILY_CAP } from "@/lib/mock";
import { runBrief, BRIEF_DAILY_CAP } from "@/lib/brief";
import { GET as storiesGet, POST as storiesPost } from "@/app/api/stories/route";
import { PATCH as storyPatch, DELETE as storyDelete } from "@/app/api/stories/[id]/route";
import { GET as coverageGet } from "@/app/api/stories/coverage/route";
import { POST as draftPost } from "@/app/api/stories/draft-from-resume/route";
import { GET as draftGet } from "@/app/api/stories/draft-from-resume/[id]/route";
import { GET as mocksGet, POST as mocksPost } from "@/app/api/mocks/route";
import { GET as mockGet } from "@/app/api/mocks/[id]/route";
import { POST as answerPost } from "@/app/api/mocks/[id]/answer/route";
import { POST as finishPost } from "@/app/api/mocks/[id]/finish/route";
import { GET as briefGet, POST as briefPost } from "@/app/api/applications/[id]/brief/route";
import { RESUME } from "../unit/resume.test";
import type { CompanyBrief, MockSession, Story, StoryDraft } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
vi.mock("@/lib/connectors/wikipedia", () => ({
  fetchWikipedia: async () => [{ type: "article", url: "https://en.wikipedia.org/wiki/Acme_Corp", title: "Acme Corp", source: "wikipedia",
    text: "Acme Corp is a maker of rocket skates and anvils. It sells to coyotes worldwide." }],
}));
vi.mock("@/lib/connectors/hn", () => ({
  fetchHn: async () => [
    { type: "news", url: "https://news.example/acme-api", title: "Acme launches Roadrunner API", source: "hn", publishedAt: "2026-11-30T10:00:00Z",
      text: "Acme launches Roadrunner API. Acme opened its API to developers." },
    { type: "news", url: "https://news.example/other", title: "Unrelated story", source: "hn", text: "Nothing here", publishedAt: null },
  ],
}));

const TAG = "zb2";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie } });
const send = (cookie: string, body: unknown, method = "POST") =>
  new Request("http://localhost:3000/x", { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}
const lastJob = async (table: string) => (await q<{ id: string }>(`SELECT id FROM ${table} ORDER BY created_at DESC LIMIT 1`))[0].id;

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let goal = "";
let app = "";
let bApp = "";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  await saveResume(A.id, RESUME);
  [{ id: goal }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, kind) VALUES ($1, 'Interview prep: Backend', 'interview') RETURNING id`, [A.id]);
  for (const [i, [category, question]] of [["behavioral", "Tell me about running Kafka at Acme."], ["technical", "Explain Kafka partitions."]].entries()) {
    await q(`INSERT INTO interview_questions (user_id, goal_id, ord, category, topic, question) VALUES ($1, $2, $3, $4, 'Behavioral', $5)`, [A.id, goal, i, category, question]);
  }
  [{ id: app }] = await q<{ id: string }>(`INSERT INTO applications (user_id, company, role, goal_id, job_text) VALUES ($1, 'Acme', 'Backend Engineer', $2, 'Python and Kafka engineer') RETURNING id`, [A.id, goal]);
  [{ id: bApp }] = await q<{ id: string }>(`INSERT INTO applications (user_id, company, role) VALUES ($1, 'Initech', 'Engineer') RETURNING id`, [B.id]);
});
afterAll(async () => {
  for (const u of [A, B]) {
    await q(`DELETE FROM stories WHERE user_id = $1`, [u.id]);
    await q(`DELETE FROM mock_sessions WHERE user_id = $1`, [u.id]);
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await stopBoss();
  await pool.end();
});

describe("story bank", () => {
  let story: Story;
  it("CRUD, coverage, and B can't see or touch A's stories", async () => {
    const res = await storiesPost(send(A.cookie, { title: "Kafka outage", action: "Ran Kafka", competencies: ["ownership", "failure"] }));
    expect(res.status).toBe(201);
    story = (await res.json()).story;
    expect(story).toMatchObject({ title: "Kafka outage", situation: "", source: "user", metrics: [] });
    expect((await storiesPost(send(A.cookie, { title: "x", competencies: ["heroism"] }))).status).toBe(400);
    const patched = await storyPatch(send(A.cookie, { result: "Fewer pages", metrics: ["2 incidents"] }, "PATCH"), ctx(story.id));
    expect((await patched.json()).story).toMatchObject({ title: "Kafka outage", result: "Fewer pages", metrics: ["2 incidents"] });
    const cov = await (await coverageGet(get(A.cookie))).json();
    expect(cov.competencies).toContainEqual({ name: "ownership", count: 1 });
    expect(cov.gaps).toContain("conflict");

    expect((await (await storiesGet(get(B.cookie))).json()).stories).toEqual([]);
    expect((await storyPatch(send(B.cookie, { title: "pwned" }, "PATCH"), ctx(story.id))).status).toBe(404);
    expect((await storyDelete(get(B.cookie), ctx(story.id))).status).toBe(404);
    expect((await (await storiesGet(get(A.cookie))).json()).stories).toHaveLength(1);
  });
  it("drafts from the resume: grounded, not saved, private", async () => {
    expect((await draftPost(send(B.cookie, {}))).status).toBe(404); // B has no resume
    const res = await draftPost(send(A.cookie, {}));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    expect((await (await draftGet(get(A.cookie), ctx(id))).json()).status).toBe("queued");
    await runStoryDraft(id);
    const body = await (await draftGet(get(A.cookie), ctx(id))).json() as { status: string; drafts: StoryDraft[] };
    expect(body.status).toBe("ready");
    expect(body.drafts.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(body.drafts)).not.toMatch(/Google|300|heroism/);
    expect(body.drafts.every((d) => d.source === "resume_draft" && d.competencies.every((c) => c === "impact"))).toBe(true);
    expect((await draftGet(get(B.cookie), ctx(id))).status).toBe(404);
    expect((await (await storiesGet(get(A.cookie))).json()).stories).toHaveLength(1); // drafts not auto-saved
  });
});

describe("mock interviews", () => {
  let s: MockSession;
  const answer = (cookie: string, id: string, body: unknown) => answerPost(send(cookie, body), ctx(id));
  const session = async (id: string) => (await (await mockGet(get(A.cookie), ctx(id))).json()).session as MockSession;

  it("creates from the application's goal questions, then least-covered competencies; private", async () => {
    const res = await mocksPost(send(A.cookie, { roundType: "behavioral", applicationId: app, questions: 3 }));
    expect(res.status).toBe(201);
    s = (await res.json()).session;
    expect(s).toMatchObject({ goalId: goal, applicationId: app, status: "active", overall: null });
    expect(s.turns.map((t) => t.question)[0]).toBe("Tell me about running Kafka at Acme.");
    expect(s.turns).toHaveLength(3);
    expect(s.turns[1].question).toMatch(/led a group/i); // ownership is covered by A's story
    expect((await mocksPost(send(B.cookie, { roundType: "behavioral", goalId: goal }))).status).toBe(400);
    expect((await mocksPost(send(B.cookie, { roundType: "behavioral", applicationId: app }))).status).toBe(400);
    expect((await mocksPost(send(A.cookie, { roundType: "behavioral", questions: 9 }))).status).toBe(400);
    expect((await mockGet(get(B.cookie), ctx(s.id))).status).toBe(404);
    expect((await answer(B.cookie, s.id, { turn: 0, answer: "hi" })).status).toBe(404);
  });
  it("scores an answer against the rubric, asks one follow-up, grounds the better answer, feeds mastery", async () => {
    const long = "At Acme I ran Kafka for the team. The situation was frequent outages, my task was to stabilise it, and the result was fewer pages.";
    expect((await answer(A.cookie, s.id, { turn: 0, answer: long })).status).toBe(202);
    expect((await answer(A.cookie, s.id, { turn: 0, answer: long })).status).toBe(409); // still scoring
    expect((await answer(A.cookie, s.id, { turn: 0, answer: "x", isFollowUp: true })).status).toBe(409); // no follow-up yet
    await runMockScore(await lastJob("mock_scorings"));
    let t = (await session(s.id)).turns[0];
    expect(t).toMatchObject({ answer: long, scoring: false, followUp: "What was the measurable result of your work?" });
    expect(t.score).toMatchObject({ structure: 4, metrics: 3, relevance: 5, total: 75 });
    expect(t.score!.betterAnswer).not.toMatch(/Netflix|40/);
    const [m] = await q<{ kind: string }>(`SELECT kind FROM interactions WHERE user_id = $1 AND goal_id = $2 AND question_id IS NOT NULL`, [A.id, goal]);
    expect(m.kind).toBe("confident");

    expect((await answer(A.cookie, s.id, { turn: 0, answer: "Short.", isFollowUp: true })).status).toBe(202);
    await runMockScore(await lastJob("mock_scorings"));
    t = (await session(s.id)).turns[0];
    expect(t.followUpScore?.total).toBe(25);
    expect(t.followUp).toBe("What was the measurable result of your work?"); // follow-ups don't chain
    expect((await answer(A.cookie, s.id, { turn: 0, answer: "again" })).status).toBe(409);
    expect((await answer(A.cookie, s.id, { turn: 7, answer: "x" })).status).toBe(400);
  });
  it("finish aggregates scored answers (no LLM) and shows in history", async () => {
    const res = await finishPost(get(A.cookie), ctx(s.id));
    const done = (await res.json()).session as MockSession;
    expect(done.status).toBe("done");
    expect(done.overall).toMatchObject({ total: 50, structure: 3, betterAnswer: "" });
    expect(done.overall!.improve[0]).toBe("Add a measurable result");
    expect((await answer(A.cookie, s.id, { turn: 1, answer: "late" })).status).toBe(409);
    const hist = (await (await mocksGet(get(A.cookie, `http://localhost:3000/api/mocks?goalId=${goal}`))).json()).mocks;
    expect(hist).toEqual([{ id: s.id, roundType: "behavioral", total: 50, createdAt: s.createdAt }]);
    expect((await (await mocksGet(get(B.cookie))).json()).mocks).toEqual([]);
    expect((await finishPost(get(B.cookie), ctx(s.id))).status).toBe(404);
  });
  it("non-behavioral rounds use the profile's blueprint round before the generic bank", async () => {
    await saveProfile(A.id, { roleFamily: "software", roleTitle: "Backend Engineer", level: "senior", region: "global", yearsExperience: 6, targetCompanies: [] });
    const sd = (await (await mocksPost(send(A.cookie, { roundType: "system_design", questions: 3 }))).json()).session as MockSession;
    expect(sd.turns[0].question).toMatch(/^Walk me through .+, with an example from your own work\.$/);
    expect(sd.turns.every((t) => t.questionId === null)).toBe(true);
  });
  it("caps scored answers per day", async () => {
    const res = await mocksPost(send(B.cookie, { roundType: "sales" }));
    const bs = (await res.json()).session as MockSession;
    expect(bs.turns).toHaveLength(5);
    expect((await finishPost(get(B.cookie), ctx(bs.id))).status).toBe(422);
    await q(`INSERT INTO mock_scorings (user_id, session_id, turn, status) SELECT $1, $2, 0, 'ready' FROM generate_series(1, $3)`, [B.id, bs.id, MOCK_DAILY_CAP]);
    expect((await answer(B.cookie, bs.id, { turn: 0, answer: "Sell me this pen." })).status).toBe(429);
    const [{ turns }] = await q<{ turns: MockSession["turns"] }>(`SELECT turns FROM mock_sessions WHERE id = $1`, [bs.id]);
    expect(turns[0]).toMatchObject({ answer: null, scoring: false }); // rolled back
  });
});

describe("company brief", () => {
  it("grounded in cited public sources and the resume; private; capped", async () => {
    expect((await briefPost(send(B.cookie, {}), ctx(app))).status).toBe(404);
    expect((await (await briefGet(get(A.cookie), ctx(app))).json()).status).toBe("none");
    const res = await briefPost(send(A.cookie, {}), ctx(app));
    expect(res.status).toBe(202);
    await runBrief(await lastJob("company_briefs"));
    const body = await (await briefGet(get(A.cookie), ctx(app))).json() as { status: string; result: CompanyBrief };
    expect(body.status).toBe("ready");
    const r = body.result;
    expect(r.company.summary).toContain("rocket skates");
    expect(JSON.stringify(r)).not.toMatch(/Mars|1802|Quantum|Uncited|loved by everyone|Netflix|Zorblax/);
    expect(r.company.products).toEqual(["Acme Corp"]);
    expect(r.company.recentNews).toEqual([{ title: "Acme launches Roadrunner API", url: "https://news.example/acme-api", date: "2026-11-30" }]);
    expect(r.company.sources.map((x) => x.url)).toContain("https://en.wikipedia.org/wiki/Acme_Corp");
    expect(r.tellMeAboutYourself).toMatch(/backend engineer/i);
    expect(r.questionsToAsk.length).toBeGreaterThanOrEqual(4);
    expect((await briefGet(get(B.cookie), ctx(app))).status).toBe(404);

    await q(`INSERT INTO company_briefs (user_id, application_id, resume, status) SELECT $1, $2, '{}', 'ready' FROM generate_series(1, $3)`, [B.id, bApp, BRIEF_DAILY_CAP]);
    await saveResume(B.id, RESUME);
    expect((await briefPost(send(B.cookie, {}), ctx(bApp))).status).toBe(429);
  });
});
