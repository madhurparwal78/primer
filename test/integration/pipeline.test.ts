process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";
process.env.RESEARCH_DAILY_CAP = "1000";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool, toVec, LOCAL_USER } from "@/lib/db";
import { embed } from "@/lib/embed";
import { runResearch } from "@/lib/research/pipeline";
import { requestResearch, stopBoss } from "@/lib/research/enqueue";
import type { ConnectorName, RawItem, ResearchTrace, StoredTopic } from "@/lib/types";

const TAG = `zq${Date.now().toString(36)}`;
const PREFIX = `https://example.test/${TAG}/`;
const [A, B, C] = [`${TAG}a`, `${TAG}b`, `${TAG}c`];

/**
 * Fixture connector: the mock plan's topics are the goal-title words and its phrases start with the topic name,
 * so items are generated for that topic. `ignore` returns nothing for that topic's original phrase, but answers
 * the REFLECT phrases ("<topic> alternative" / "<topic> explained").
 */
function fixture(source: ConnectorName, type: RawItem["type"], ignore: string | null, seen: string[]) {
  return async (query: string): Promise<RawItem[]> => {
    seen.push(query);
    const topic = query.split(" ")[0];
    if (topic === ignore && !/alternative|explained/.test(query)) return [];
    return Array.from({ length: 8 }, (_, i) => ({
      type, source,
      url: `${PREFIX}${source}/${topic}/${i}?utm_source=x`,
      title: `${topic} ${source}${i}`,
      text: `${topic} ${topic} lesson about ${source}${i}x ${source}${i}y`,
    }));
  };
}
const fixtures = (ignore: string | null, seen: Record<string, string[]> = { arxiv: [], hn: [] }) => ({
  arxiv: fixture("arxiv", "paper", ignore, seen.arxiv),
  hn: fixture("hn", "news", ignore, seen.hn),
  youtube: async (): Promise<RawItem[]> => [],
  searxng: async (): Promise<RawItem[]> => { throw new Error("searxng down"); },
});

async function newGoal(title: string, topics: StoredTopic[] = []) {
  const [g] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, topics) VALUES ($1, $2, 'beginner', $3) RETURNING id`,
    [LOCAL_USER, title, JSON.stringify(topics)],
  );
  return g.id;
}
async function research(goalId: string, fetchers: Parameters<typeof runResearch>[1]) {
  const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(r.id, fetchers);
  type Run = { status: string; mode: string; items_added: number; items_linked: number; llm_calls: number; error: string | null; trace: ResearchTrace };
  return (await q<Run>(`SELECT * FROM research_runs WHERE id = $1`, [r.id]))[0];
}
const countItems = async () =>
  (await q<{ n: number }>(`SELECT count(*)::int AS n FROM content_items WHERE canonical_url LIKE $1`, [`${PREFIX}%`]))[0].n;

let curatedId = "";
let firstGoal = "";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  const [vec] = await embed([`${A} ${A} curated handbook`]);
  [{ id: curatedId }] = await q<{ id: string }>(
    `INSERT INTO content_items (type, canonical_url, title, summary, source, curated, quality, embedding)
     VALUES ('resource', $1, $2, $2, 'github:test/list', true, 0.75, $3) RETURNING id`,
    [`${PREFIX}curated/1`, `${A} curated handbook`, toVec(vec)],
  );
});

afterAll(async () => {
  await q(`DELETE FROM goals WHERE title LIKE $1`, [`%${TAG}%`]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`${PREFIX}%`]);
  await stopBoss();
  await pool.end();
});

describe("agentic research pipeline", () => {
  it("covers every topic: a thin topic triggers exactly one REFLECT call, recorded in the trace", async () => {
    const seen = { arxiv: [] as string[], hn: [] as string[] };
    firstGoal = await newGoal(`${A} ${B} ${C}`);
    const run = await research(firstGoal, { fetchers: fixtures(C, seen) });
    expect(run.error).toBeNull();
    // plan + reflect + ceil(30 new items / 20 per batch)
    expect(run).toMatchObject({ status: "succeeded", mode: "full", items_added: 30, llm_calls: 1 + 1 + 2 });
    expect(run.trace).toMatchObject({ rounds: 2, reflected: [C], llmCalls: 4, budgetExhausted: false, fallback: 0 });
    expect(run.trace.coverageBefore[C]).toBe(0);
    for (const t of [A, B, C]) expect(run.trace.coverageAfter[t]).toBeGreaterThanOrEqual(3);
    expect(run.trace.fetched.arxiv).toBeGreaterThan(0);
    expect(run.trace.fetched.hn).toBeGreaterThan(0);
    // Source diversity enforced in code: HN got a phrase for every topic.
    for (const t of [A, B, C]) expect(seen.hn.some((x) => x.startsWith(t))).toBe(true);

    const [link] = await q<{ topic: string }>(`SELECT topic FROM goal_items WHERE goal_id = $1 AND item_id = $2`, [firstGoal, curatedId]);
    expect(link?.topic).toBe(A); // library/curated item linked in full mode
    const [{ n }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id WHERE gi.goal_id = $1`,
      [firstGoal],
    );
    expect(n).toBe(30);
    const [goal] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [firstGoal]);
    expect(goal.topics.map((t) => t.name)).toEqual([A, B, C]);
    expect(goal.topics[2].phrases).toContain(`${C} alternative`);
    expect(goal.topics[0].embedding).toHaveLength(384);
  });

  it("respects MAX_LLM_CALLS: no budget left for enrichment ⇒ extractive fallback, no quizzes", async () => {
    process.env.MAX_LLM_CALLS = "2";
    try {
      const [d, e, f] = [`${TAG}d`, `${TAG}e`, `${TAG}f`];
      const goalId = await newGoal(`${d} ${e} ${f}`);
      const run = await research(goalId, { fetchers: fixtures(f) });
      expect(run).toMatchObject({ status: "succeeded", mode: "full", llm_calls: 2 });
      expect(run.trace).toMatchObject({ budgetExhausted: true, enriched: 0 });
      expect(run.items_added).toBeGreaterThan(0);
      expect(run.trace.fallback).toBe(run.items_added);
      const rows = await q<{ summary: string; quizzes: number }>(
        `SELECT ci.summary, (SELECT count(*)::int FROM quiz_questions qq WHERE qq.item_id = ci.id) AS quizzes
           FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1`,
        [goalId],
      );
      expect(rows.every((r) => r.quizzes === 0 && r.summary.includes("lesson about"))).toBe(true);
    } finally {
      delete process.env.MAX_LLM_CALLS;
    }
  });

  it("same corpus for a new goal: library items are linked, nothing duplicated, no fetch needed", async () => {
    const before = await countItems();
    const goalId = await newGoal(`${A} ${B} ${C}`);
    const boom = async (): Promise<RawItem[]> => { throw new Error("must not fetch"); };
    const run = await research(goalId, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom } });
    expect(run).toMatchObject({ status: "succeeded", mode: "full", items_added: 0, llm_calls: 1 });
    expect(run.items_linked).toBeGreaterThanOrEqual(30);
    expect(run.trace.rounds).toBe(0);
    expect(await countItems()).toBe(before);
  });

  it("library mode: goal with a plan and enough coverage per topic ⇒ 0 LLM calls", async () => {
    const [{ topics }] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [firstGoal]);
    const goalId = await newGoal(`${A} library ${TAG}`, topics);
    const boom = async (): Promise<RawItem[]> => { throw new Error("must not fetch"); };
    const run = await research(goalId, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom } });
    expect(run).toMatchObject({ status: "succeeded", mode: "library", llm_calls: 0 });
    expect(run.items_linked).toBeGreaterThanOrEqual(18);
  });

  it("MAX_LLM_CALLS=0: no plan call, single fallback topic named after the goal", async () => {
    process.env.MAX_LLM_CALLS = "0";
    try {
      const title = `${TAG}g ${TAG}h`;
      const goalId = await newGoal(title);
      const run = await research(goalId, { fetchers: fixtures(null) });
      expect(run).toMatchObject({ status: "succeeded", llm_calls: 0 });
      expect(run.trace.budgetExhausted).toBe(true);
      const [{ topics }] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [goalId]);
      expect(topics.map((t) => [t.name, t.phrases])).toEqual([[title, [title]]]);
    } finally {
      delete process.env.MAX_LLM_CALLS;
    }
  });

  it("runResearch only claims queued runs (duplicate delivery is a no-op)", async () => {
    const goalId = await newGoal(`dup ${TAG}`);
    const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id, status) VALUES ($1, 'running') RETURNING id`, [goalId]);
    const boom = async (): Promise<RawItem[]> => { throw new Error("must not fetch"); };
    await runResearch(r.id, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom } });
    const [run] = await q<{ status: string; llm_calls: number; trace: unknown }>(`SELECT * FROM research_runs WHERE id = $1`, [r.id]);
    expect(run).toMatchObject({ status: "running", llm_calls: 0, trace: null });
  });
});

describe("requestResearch", () => {
  // Never hand test jobs to a live worker on the same DB.
  const send = vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

  it("sends one attempt with a 1h expiry; 409 while active, 429 within cooldown", async () => {
    const goalId = await newGoal(`enqueue ${TAG}`);
    const first = await requestResearch(goalId);
    expect("runId" in first).toBe(true);
    expect(send).toHaveBeenLastCalledWith("research", { runId: "runId" in first ? first.runId : "" }, { retryLimit: 0, expireInSeconds: 3600 });
    expect(await requestResearch(goalId)).toMatchObject({ status: 409 });
    await q(`UPDATE research_runs SET status = 'succeeded', finished_at = now() WHERE goal_id = $1`, [goalId]);
    expect(await requestResearch(goalId)).toMatchObject({ status: 429 });
  });

  it("concurrent requests for one goal: exactly one run, the other gets 409", async () => {
    const goalId = await newGoal(`race ${TAG}`);
    const results = await Promise.all([requestResearch(goalId), requestResearch(goalId), requestResearch(goalId)]);
    expect(results.filter((r) => "runId" in r)).toHaveLength(1);
    expect(results.filter((r) => "status" in r && r.status === 409)).toHaveLength(2);
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM research_runs WHERE goal_id = $1`, [goalId]);
    expect(n).toBe(1);
  });

  it("if boss.send fails the run is marked failed and the goal is not locked", async () => {
    const goalId = await newGoal(`sendfail ${TAG}`);
    send.mockRejectedValueOnce(new Error("boss down"));
    await expect(requestResearch(goalId)).rejects.toThrow("boss down");
    const [run] = await q<{ status: string; error: string }>(`SELECT status, error FROM research_runs WHERE goal_id = $1`, [goalId]);
    expect(run).toMatchObject({ status: "failed", error: "enqueue failed: boss down" });
    expect("runId" in (await requestResearch(goalId))).toBe(true);
  });

  it("stale queued/running rows (>1h, e.g. crashed worker) are reaped instead of locking the goal", async () => {
    const goalId = await newGoal(`stale ${TAG}`);
    const [old] = await q<{ id: string }>(
      `INSERT INTO research_runs (goal_id, status, created_at) VALUES ($1, 'running', now() - interval '2 hours') RETURNING id`,
      [goalId],
    );
    expect("runId" in (await requestResearch(goalId))).toBe(true);
    const [run] = await q<{ status: string; error: string }>(`SELECT status, error FROM research_runs WHERE id = $1`, [old.id]);
    expect(run).toMatchObject({ status: "failed", error: "worker lost" });
  });
});
