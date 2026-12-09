process.env.RESEARCH_DAILY_CAP = "1000";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { runResearch } from "@/lib/research/pipeline";
import { tailorJob } from "@/lib/tailor";
import { questionSources } from "@/lib/interview";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { POST as prepRoute } from "@/app/api/interview-prep/route";
import { GET as questionsRoute } from "@/app/api/goals/[id]/questions/route";
import { GET as getGoal } from "@/app/api/goals/[id]/route";
import { GET as feedRoute } from "@/app/api/goals/[id]/feed/route";
import { POST as interact } from "@/app/api/interactions/route";
import { GET as searchRoute } from "@/app/api/search/route";
import { POST as tailorRoute } from "@/app/api/resume/tailor/route";
import { GET as tailorGet } from "@/app/api/resume/tailor/[id]/route";
import { POST as applyRoute } from "@/app/api/resume/tailor/[id]/apply/route";
import { GET as versionsRoute } from "@/app/api/resume/versions/route";
import { GET as versionGet, DELETE as versionDelete } from "@/app/api/resume/versions/[id]/route";
import { GET as appsGet, POST as appsPost } from "@/app/api/applications/route";
import { PATCH as appPatch, DELETE as appDelete } from "@/app/api/applications/[id]/route";
import { RESUME } from "../unit/resume.test";
import { JOB } from "../unit/careers.test";
import type { InterviewQuestion, ResearchTrace, TailorResult } from "@/lib/types";

// Never hand test jobs to a live worker: capture pg-boss sends.
vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

const TAG = "zcareers";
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
let goalId = "";
let questions: InterviewQuestion[] = [];

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  await saveResume(A.id, RESUME);
});
afterAll(async () => {
  for (const u of [A, B]) {
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await stopBoss();
  await pool.end();
});

describe("interview prep", () => {
  it("401 signed out; 400 with neither job nor resume; 404 'saved' without a resume", async () => {
    expect((await prepRoute(send("", { jobText: JOB }))).status).toBe(401);
    const none = await prepRoute(send(A.cookie, { level: "advanced" }));
    expect(none.status).toBe(400);
    expect((await none.json()).code).toBe("invalid_job_text");
    expect((await prepRoute(send(B.cookie, { resume: "saved" }))).status).toBe(404);
  });

  it("creates a private interview goal and research writes 8-25 grounded questions in every required category", async () => {
    const res = await prepRoute(send(A.cookie, { jobText: JOB, resume: "saved" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    goalId = body.goalId;
    expect(body.runId).toBeTruthy();
    const [g] = await q<{ kind: string; context: string; resume_text: string }>(`SELECT kind, context, resume_text FROM goals WHERE id = $1`, [goalId]);
    expect(g).toMatchObject({ kind: "interview", context: JOB });
    expect(g.resume_text).toContain("Ran Kafka");

    const empty = async () => [];
    await runResearch(body.runId, { fetchers: { wikipedia: empty, arxiv: empty, hn: empty, youtube: empty, searxng: empty } });
    const [run] = await q<{ status: string; trace: ResearchTrace; llm_calls: number }>(`SELECT status, trace, llm_calls FROM research_runs WHERE id = $1`, [body.runId]);
    expect(run.status).toBe("succeeded");
    expect(run.llm_calls).toBeLessThanOrEqual(10);

    const list = await questionsRoute(get(A.cookie), ctx(goalId));
    expect(list.status).toBe(200);
    questions = (await list.json()).questions;
    expect(run.trace.questions).toBe(questions.length);
    expect(questions.length).toBeGreaterThanOrEqual(8);
    expect(questions.length).toBeLessThanOrEqual(25);
    expect(new Set(questions.map((x) => x.category))).toEqual(new Set(["technical", "system_design", "behavioral", "resume", "role"]));
    // The mock's fabricated story bullet ("Increased revenue 300% at Google") never survives.
    const outlines = questions.flatMap((x) => x.answerOutline).join("\n");
    expect(outlines).not.toMatch(/300%|Google/);
    expect(questions.filter((x) => x.category === "resume").every((x) => x.answerOutline.some((o) => /Builds data pipelines|Prepare a story/.test(o)))).toBe(true);

    const tech = await questionsRoute(get(A.cookie, "http://x/?category=technical"), ctx(goalId));
    expect((await tech.json()).questions.every((x: InterviewQuestion) => x.category === "technical")).toBe(true);
    expect((await questionsRoute(get(A.cookie, "http://x/?category=nope"), ctx(goalId))).status).toBe(400);
  });

  it("questions stay private: never in content_items, other users' search, or B's routes", async () => {
    const texts = questions.map((x) => x.question);
    expect((await q(`SELECT 1 FROM content_items WHERE title = ANY($1) OR summary = ANY($1)`, [texts])).length).toBe(0);
    const search = await (await searchRoute(get(B.cookie, `http://x/?q=${encodeURIComponent(texts[0])}`))).json();
    expect(JSON.stringify(search)).not.toContain(texts[0]);
    expect((await questionsRoute(get(B.cookie), ctx(goalId))).status).toBe(404);
    expect((await interact(send(B.cookie, { goalId, questionId: questions[0].id, kind: "confident" }))).status).toBe(404);
  });

  it("question cards in the feed; confident/practice_again feed topic mastery", async () => {
    const feed = await (await feedRoute(get(A.cookie), ctx(goalId))).json();
    expect(feed.cards.some((c: { kind: string }) => c.kind === "question")).toBe(true);
    const tech = questions.find((x) => x.category === "technical")!;
    expect((await interact(send(A.cookie, { goalId, questionId: tech.id, kind: "practice_again" }))).status).toBe(201);
    expect((await interact(send(A.cookie, { goalId, questionId: tech.id, kind: "confident" }))).status).toBe(201);
    expect((await interact(send(A.cookie, { goalId, itemId: tech.id, kind: "confident" }))).status).toBe(400); // needs questionId
    const { topicStats } = await (await getGoal(get(A.cookie), ctx(goalId))).json();
    expect(topicStats.find((t: { name: string }) => t.name === tech.topic).mastery).toBeGreaterThan(0);
    const next = await (await feedRoute(get(A.cookie), ctx(goalId))).json();
    expect(next.cards.some((c: { kind: string; question?: { id: string } }) => c.kind === "question" && c.question!.id === tech.id)).toBe(false);
  });

  it("question sources prefer curated interview banks", async () => {
    const [{ id }] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, source, curated) VALUES ('resource', $1, 'Kafka interview questions', 'github:kdn251/interviews', true) RETURNING id`,
      [`https://example.test/${TAG}/bank`]);
    await q(`INSERT INTO goal_items (goal_id, item_id, relevance, topic) VALUES ($1, $2, 0.1, 'Kafka')`, [goalId, id]);
    expect((await questionSources(goalId))[0].title).toBe("Kafka interview questions");
  });
});

describe("resume tailoring", () => {
  let tailorId = "";
  let result: TailorResult;
  it("401 / 404 without a resume / 400 without job; 202 queues a job", async () => {
    expect((await tailorRoute(send("", { jobText: JOB }))).status).toBe(401);
    expect((await tailorRoute(send(B.cookie, { jobText: JOB }))).status).toBe(404);
    expect((await tailorRoute(send(A.cookie, {}))).status).toBe(400);
    const res = await tailorRoute(send(A.cookie, { goalId }));
    expect(res.status).toBe(202);
    tailorId = (await res.json()).id;
    expect(await (await tailorGet(get(A.cookie), ctx(tailorId))).json()).toEqual({ status: "queued" });
  });

  it("worker: fabricated rewrite (Kubernetes, 40%) dropped, grounded kept, gaps listed", async () => {
    await tailorJob.process(tailorId);
    const body = await (await tailorGet(get(A.cookie), ctx(tailorId))).json();
    expect(body.status).toBe("ready");
    result = body.result;
    const afters = result.bullets.map((b) => b.after).join("\n") + (result.summary?.after ?? "");
    expect(afters).not.toMatch(/Kubernetes|40/);
    expect(result.skillsSection!.technical).not.toContain("Kubernetes");
    expect(result.skillsSection!.functional).toEqual(["data pipelines"]);
    expect(result.keywords!.length).toBeGreaterThan(0);
    expect(result.bullets.length).toBe(2);
    expect(result.gaps).toContain("kubernetes");
    expect(typeof result.scoreBefore).toBe("number");
    expect((await tailorGet(get(B.cookie), ctx(tailorId))).status).toBe(404);
  });

  it("apply saves a COPY; master untouched; versions are private", async () => {
    expect((await applyRoute(send(A.cookie, { accept: [9], summary: false, skills: false }), ctx(tailorId))).status).toBe(400);
    expect((await applyRoute(send(B.cookie, { accept: [0], summary: true, skills: true }), ctx(tailorId))).status).toBe(404);
    // The mock's B1 rewrite carries "[add metric]": saving it unfilled is refused; the user's filled-in edit is used.
    expect(result.bullets[0].after).toContain("[add metric]");
    const unfilled = await applyRoute(send(A.cookie, { accept: [0], summary: true, skills: true }), ctx(tailorId));
    expect((await unfilled.json()).code).toBe("unfilled_placeholder");
    const filled = result.bullets[0].after.replace("[add metric]", "20%");
    const res = await applyRoute(send(A.cookie, { accept: [0], summary: true, skills: true, edits: { 0: `  ${filled} ` } }), ctx(tailorId));
    expect(res.status).toBe(201);
    const { versionId } = await res.json();
    const copy = (await (await versionGet(get(A.cookie), ctx(versionId))).json()).resume;
    expect(copy.summary).toBe(result.summary!.after);
    expect(copy.summary.split("\n")).toHaveLength(3);
    expect(copy.experience[0].bullets[1]).toBe(filled);
    expect(copy.skillGroups).toEqual(result.skillsSection);
    const [{ data }] = await q<{ data: typeof RESUME }>(`SELECT data FROM resumes WHERE user_id = $1`, [A.id]);
    expect(data).toEqual(RESUME);
    const { versions } = await (await versionsRoute(get(A.cookie))).json();
    expect(versions).toEqual([expect.objectContaining({ id: versionId, goalId, name: expect.stringContaining("Tailored for") })]);
    expect((await (await versionsRoute(get(B.cookie))).json()).versions).toEqual([]);
    expect((await versionGet(get(B.cookie), ctx(versionId))).status).toBe(404);
    expect((await versionDelete(get(B.cookie), ctx(versionId))).status).toBe(404);
  });

  it("per-user daily cap", async () => {
    process.env.TAILOR_DAILY_CAP = "2";
    try {
      expect((await tailorRoute(send(A.cookie, { jobText: JOB }))).status).toBe(202);
      const capped = await tailorRoute(send(A.cookie, { jobText: JOB }));
      expect(capped.status).toBe(429);
      expect((await capped.json()).code).toBe("daily_limit");
    } finally {
      delete process.env.TAILOR_DAILY_CAP;
    }
  });
});

describe("job tracker", () => {
  it("CRUD, free status transitions, ownership of goal/resume version", async () => {
    expect((await appsGet(get(""))).status).toBe(401);
    expect((await appsPost(send(A.cookie, { role: "Backend" }))).status).toBe(400);
    const [{ id: bGoal }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title) VALUES ($1, 'b goal') RETURNING id`, [B.id]);
    const foreign = await appsPost(send(A.cookie, { company: "Acme", role: "Backend", goalId: bGoal }));
    expect(foreign.status).toBe(400);
    expect((await foreign.json()).code).toBe("invalid_goal_id");
    const created = await appsPost(send(A.cookie, { company: "Acme", role: "Backend", url: "https://acme.test/job", goalId }));
    expect(created.status).toBe(201);
    const { application } = await created.json();
    expect(application).toMatchObject({ company: "Acme", status: "saved", goalId, resumeVersionId: null, notes: "" });
    for (const status of ["offer", "applied", "rejected"]) {
      const r = await appPatch(send(A.cookie, { status }, "PATCH"), ctx(application.id));
      expect((await r.json()).application.status).toBe(status);
    }
    expect((await appPatch(send(A.cookie, { status: "ghosted" }, "PATCH"), ctx(application.id))).status).toBe(400);
    expect((await appPatch(send(B.cookie, { status: "offer" }, "PATCH"), ctx(application.id))).status).toBe(404);
    expect((await (await appsGet(get(B.cookie))).json()).applications).toEqual([]);
    expect((await appDelete(get(B.cookie), ctx(application.id))).status).toBe(404);
    expect((await appDelete(get(A.cookie), ctx(application.id))).status).toBe(200);
    expect((await (await appsGet(get(A.cookie))).json()).applications).toEqual([]);
  });
});
