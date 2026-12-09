process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { q, pool, toVec, LOCAL_USER } from "@/lib/db";
import { embed } from "@/lib/embed";
import { createGoalFromJob } from "@/lib/goals";
import { saveProfile } from "@/lib/profile";
import { runResearch } from "@/lib/research/pipeline";
import { getBoss, stopBoss } from "@/lib/research/enqueue";
import { createTest, submitTest } from "@/lib/tests";
import { requestQuestionGen, questionGenJob } from "@/lib/question-gen";
import { llmGate, llmLane } from "@/lib/llm";
import { POST as generateRoute } from "@/app/api/goals/[id]/questions/generate/route";
import { config } from "@/lib/config";
import type { RawItem } from "@/lib/types";

vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));

const TAG = "zbapractice";
const none = async (): Promise<RawItem[]> => [];
const NO_FETCH = { fetchers: { arxiv: none, hn: none, youtube: none, searxng: none, wikipedia: none } };
const goals: string[] = [];
const research = async (goalId: string) => {
  const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(r.id, NO_FETCH);
  return (await q<{ status: string; trace: { questions?: number; roleDropped?: number } }>(`SELECT status, trace FROM research_runs WHERE id = $1`, [r.id]))[0];
};

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  await q(`DELETE FROM career_profiles WHERE user_id = $1`, [LOCAL_USER]);
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = ANY($1)`, [goals]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://example.test/${TAG}/%`]);
  await q(`DELETE FROM career_profiles WHERE user_id = $1`, [LOCAL_USER]);
  await stopBoss();
  await pool.end();
});

describe("fresher job goal: interview questions, aptitude and a test right after research", () => {
  let goalId: string;
  beforeAll(async () => {
    await saveProfile(LOCAL_USER, { roleFamily: "software", roleTitle: "Graduate Engineer", level: "fresher", region: "india", yearsExperience: 0, targetCompanies: [] });
    goalId = await createGoalFromJob(LOCAL_USER, { jobText: `Graduate Engineer Trainee ${TAG}\nJava, SQL and problem solving. Bengaluru.`, level: "beginner" });
    goals.push(goalId);
    const run = await research(goalId);
    expect(run.status).toBe("succeeded");
    expect(run.trace.questions).toBeGreaterThanOrEqual(8);
  });

  it("job goals get interview questions, with >= 3 behavioral/HR", async () => {
    const qs = await q<{ category: string }>(`SELECT category FROM interview_questions WHERE goal_id = $1`, [goalId]);
    expect(qs.filter((x) => x.category === "behavioral").length).toBeGreaterThanOrEqual(3);
    expect(new Set(qs.map((x) => x.category))).toEqual(expect.objectContaining({}));
    expect(qs.some((x) => x.category === "technical")).toBe(true);
  });

  it("a 10-question mixed test starts right after research and includes aptitude and interview questions", async () => {
    const t = await createTest(LOCAL_USER, { goalId, kind: "mixed", count: 10, durationMin: 15 });
    if (typeof t === "string" || !("questions" in t)) throw new Error(`no test: ${JSON.stringify(t)}`);
    expect(t.questions).toHaveLength(10);
    expect(t.questions.some((x) => x.source === "aptitude")).toBe(true);
    expect(t.questions.some((x) => x.source === "interview")).toBe(true);
    expect(t.questions.every((x) => x.answerIndex === undefined)).toBe(true); // answers hidden until submit
  });

  it("an aptitude test: computed answers grade to 100 when answered right", async () => {
    const t = await createTest(LOCAL_USER, { goalId, kind: "aptitude", count: 10, durationMin: 15 });
    if (typeof t === "string" || !("questions" in t)) throw new Error("no test");
    expect(t.questions).toHaveLength(10);
    expect(new Set(t.questions.map((x) => x.topic))).toEqual(new Set(["Quantitative aptitude", "Logical reasoning"]));
    const [{ questions }] = await q<{ questions: { id: string; answerIndex: number }[] }>(`SELECT questions FROM test_attempts WHERE id = $1`, [t.id]);
    const done = await submitTest(LOCAL_USER, t.id, questions.map((x) => ({ questionId: x.id, choiceIndex: x.answerIndex })));
    if (typeof done === "string") throw new Error(done);
    expect(done.score).toBe(100);
    expect(done.questions.every((x) => x.explanation && x.explanation.length > 10)).toBe(true);
  });

  it("learning goals never get aptitude questions in topic tests", async () => {
    const [g] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level, kind) VALUES ($1, $2, 'beginner', 'learn') RETURNING id`, [LOCAL_USER, `${TAG} learn`]);
    goals.push(g.id);
    expect(await createTest(LOCAL_USER, { goalId: g.id, kind: "topic", count: 10, durationMin: 15 })).toEqual({ available: 0 });
  });
});

describe("question-gen queue", () => {
  beforeAll(async () => {
    const [g] = await q<{ id: string }>(`SELECT id FROM goals WHERE id = ANY($1) AND kind = 'job'`, [goals]);
    const [it] = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, summary, source) VALUES ('article', $1, 'Hash tables explained', $2, 'fixture') RETURNING id`,
      [`https://example.test/${TAG}/hash`, "A hash table stores key-value pairs in buckets chosen by a hash function; lookups take constant time on average."]);
    await q(`INSERT INTO goal_items (goal_id, item_id, topic, relevance) VALUES ($1, $2, 'Hashing', 0.9)`, [g.id, it.id]);
  });
  it("'Generate more questions' is queued (the queue exists) and the worker job runs", async () => {
    const [g] = await q<{ id: string }>(`SELECT id FROM goals WHERE id = ANY($1) AND kind = 'job'`, [goals]);
    const res = await generateRoute(new Request("http://t", { method: "POST" }), { params: Promise.resolve({ id: g.id }) });
    expect(res.status).toBe(202);
    const { id } = await res.json();
    await questionGenJob.process(id);
    expect((await q<{ status: string }>(`SELECT status FROM question_gens WHERE id = $1`, [id]))[0].status).toBe("ready");
  });

  it("a failed enqueue is marked failed, answered 503, and doesn't use up the daily cap", async () => {
    const [g] = await q<{ id: string }>(`SELECT id FROM goals WHERE id = ANY($1) AND kind = 'job'`, [goals]);
    await q(`DELETE FROM question_gens WHERE user_id = $1`, [LOCAL_USER]);
    const boss = await getBoss();
    const send = vi.spyOn(boss, "send").mockRejectedValue(new Error("Queue question-gen does not exist"));
    for (let i = 0; i < config.QUESTION_GEN_DAILY_CAP + 2; i++) await expect(requestQuestionGen(LOCAL_USER, g.id)).rejects.toThrow("does not exist");
    const res = await generateRoute(new Request("http://t", { method: "POST" }), { params: Promise.resolve({ id: g.id }) });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/Couldn't write new questions/);
    send.mockRestore();
    const rows = await q<{ status: string }>(`SELECT status FROM question_gens WHERE user_id = $1`, [LOCAL_USER]);
    expect(rows.every((r) => r.status === "failed")).toBe(true);
    expect(await requestQuestionGen(LOCAL_USER, g.id)).toHaveProperty("id"); // the cap is still free
  });
});

describe("role-relevance gate in research", () => {
  it("a payments backend goal never links front-end or accounting-software items", async () => {
    const jobText = `Backend Engineer, Payments ${TAG}\nBuild payment APIs in Go and PostgreSQL: ledgers, idempotency, reconciliation.`;
    const goalId = await createGoalFromJob(LOCAL_USER, { jobText, level: "intermediate" });
    goals.push(goalId);
    const topic = "Payment APIs";
    await q(`UPDATE goals SET topics = $2 WHERE id = $1`, [goalId, JSON.stringify([{ name: topic, order: 0, phrases: [`${TAG} payment apis`] }])]);
    const [{ title }] = await q<{ title: string }>(`SELECT title FROM goals WHERE id = $1`, [goalId]);
    const [vec] = await embed([`${topic}: ${title}`]); // the topic's own vector: every item below is a perfect topic match
    const titles = ["Payment APIs: idempotency keys in Go", "LedgerSMB accounting software payments", "Front end interview preparation for payments"];
    await q(
      `INSERT INTO content_items (type, canonical_url, title, summary, source, embedding)
       SELECT 'article', 'https://example.test/${TAG}/' || i, t, 'Payment APIs idempotency', 'fixture', $2::vector
         FROM unnest($1::text[]) WITH ORDINALITY AS u(t, i)`, [titles, toVec(vec)]);
    const run = await research(goalId);
    expect(run.status).toBe("succeeded");
    const linked = (await q<{ title: string }>(
      `SELECT ci.title FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1 AND ci.canonical_url LIKE $2`,
      [goalId, `https://example.test/${TAG}/%`])).map((x) => x.title);
    expect(linked).toEqual(["Payment APIs: idempotency keys in Go"]);
    expect(run.trace.roleDropped).toBeGreaterThanOrEqual(2);
  });
});

describe("interactive jobs don't wait behind research", () => {
  it("a mock-score-style job starts within one in-flight LLM call while a slow research-style job holds the LLM", async () => {
    // Same wiring as worker.ts: separate pg-boss queues; the interactive handler runs in the interactive LLM lane.
    const boss = await getBoss();
    const [bg, fg] = [`${TAG}-bg`, `${TAG}-fg`];
    for (const n of [bg, fg]) await boss.createQueue(n);
    const CALL_MS = 700;
    const llm = () => llmGate(() => new Promise((r) => setTimeout(r, CALL_MS))); // a slow mock LLM call
    let bgDone = 0;
    let fgFinished = 0;
    await boss.work(bg, { pollingIntervalSeconds: 0.5 }, async () => {
      for (let i = 0; i < 4; i++) await llm(); // research: 4 sequential calls (~2.8 s)
      bgDone = Date.now();
    });
    await boss.work(fg, { pollingIntervalSeconds: 0.5, localConcurrency: 2 }, async () => llmLane.run("interactive", async () => {
      await llm();
      fgFinished = Date.now();
    }));
    await boss.send(bg, {});
    await new Promise((r) => setTimeout(r, 1200)); // research is mid-call
    const sent = Date.now();
    await boss.send(fg, {});
    for (let i = 0; i < 100 && !(fgFinished && bgDone); i++) await new Promise((r) => setTimeout(r, 100));
    await boss.offWork(bg);
    await boss.offWork(fg);
    const waited = fgFinished - sent;
    console.log(`[lanes] interactive job finished ${waited} ms after send; research finished ${bgDone - sent} ms after`);
    expect(fgFinished).toBeGreaterThan(0);
    expect(waited).toBeLessThan(2 * CALL_MS + 800); // ≤ the in-flight call + its own call + polling, not the whole research run
    expect(fgFinished).toBeLessThan(bgDone);
  });
});
