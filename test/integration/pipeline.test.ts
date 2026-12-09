process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";
process.env.RESEARCH_DAILY_CAP = "1000";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool, toVec, LOCAL_USER } from "@/lib/db";
import { embed } from "@/lib/embed";
import { runResearch } from "@/lib/research/pipeline";
import { createGoalFromJob } from "@/lib/goals";
import { llmObject } from "@/lib/llm";
import { requestResearch, stopBoss } from "@/lib/research/enqueue";
import type { ConnectorName, RawItem, ResearchProgress, ResearchTrace, StoredTopic } from "@/lib/types";

// Spy on every LLM call (still served by the mock provider) so tests can inspect prompts.
vi.mock("@/lib/llm", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/llm")>();
  return { ...m, llmObject: vi.fn(m.llmObject) };
});

// Constant: every run gets a fresh primer_test DB, and fake (hash) embeddings must see identical tokens each run.
// Never hand test jobs to a live worker on the same DB: capture pg-boss sends instead.
const send = vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
const insert = vi.spyOn(PgBoss.prototype, "insert").mockResolvedValue(null);
const TAG = "zqtest";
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
  wikipedia: async (): Promise<RawItem[]> => [],
});

async function newGoal(title: string, topics: StoredTopic[] = []) {
  const [g] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, topics) VALUES ($1, $2, 'intermediate', $3) RETURNING id`,
    [LOCAL_USER, title, JSON.stringify(topics)],
  );
  return g.id;
}
async function research(goalId: string, fetchers: Parameters<typeof runResearch>[1]) {
  const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(r.id, fetchers);
  type Run = {
    status: string; mode: string; items_added: number; items_linked: number; llm_calls: number; error: string | null;
    trace: ResearchTrace; progress: ResearchProgress;
  };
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
    // Snapshot the live progress row from inside a fetch (i.e. mid-run).
    const mid: ResearchProgress[] = [];
    const f = fixtures(C, seen);
    const arxiv = async (query: string) => {
      const [r] = await q<{ progress: ResearchProgress }>(`SELECT progress FROM research_runs WHERE goal_id = $1`, [firstGoal]);
      mid.push(r.progress);
      return f.arxiv(query);
    };
    const run = await research(firstGoal, { fetchers: { ...f, arxiv } });
    expect(run.error).toBeNull();
    // plan + reflect + ceil(30 new items / 20 per batch) + 3 topic scenes + 1 curated batch (the linked handbook)
    expect(run).toMatchObject({ status: "succeeded", mode: "full", items_added: 30, llm_calls: 1 + 1 + 2 + 3 + 1 });
    expect(run.trace).toMatchObject({
      rounds: 2, reflected: [C], llmCalls: 8, budgetExhausted: false, fallback: 0, curatedEnriched: 1, animations: 3, manimQueued: 0,
    });

    expect(mid.length).toBeGreaterThan(0);
    expect(mid.every((p) => p.stage === "fetching" && p.total! > 0 && p.llmBudget === 10)).toBe(true);
    expect(mid.some((p) => p.round === 2)).toBe(true);
    expect(run.progress).toMatchObject({ stage: "done", llmCalls: run.llm_calls, llmBudget: 10, round: 2 });
    expect(run.progress.fetched.arxiv).toBeGreaterThan(0);
    expect(Date.parse(run.progress.updatedAt)).toBeGreaterThanOrEqual(Date.parse(mid.at(-1)!.updatedAt));

    const [cur] = await q<{ about: string; learn: string; curated: boolean }>(`SELECT about, learn, curated FROM content_items WHERE id = $1`, [curatedId]);
    expect(cur).toMatchObject({ curated: true, learn: `Use ${A} curated handbook` });
    const cards = await q<{ about: string; learn: string; key_points: string[]; title: string; flow: string[] | null }>(
      `SELECT ci.about, ci.learn, ci.key_points, ci.title, ci.flow FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
        WHERE gi.goal_id = $1 AND NOT ci.curated`,
      [firstGoal],
    );
    expect(cards.every((c) => c.about === c.title && c.learn.startsWith("Explain") && c.key_points.length >= 1 && c.flow?.length === 3)).toBe(true);
    // the mock's second key point repeats the title: dropped as a near-duplicate (> 0.85 Jaccard)
    expect(cards.every((c) => !c.key_points.some((k) => k === c.title))).toBe(true);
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

  it("curated enrichment never exceeds the budget", async () => {
    process.env.MAX_LLM_CALLS = "2";
    try {
      const [m, n] = [`${TAG}m`, `${TAG}n`];
      const vecs = await embed([0, 1, 2].map((i) => `${m} ${m} curated guide${i}`));
      const ids = (
        await q<{ id: string }>(
          `INSERT INTO content_items (type, canonical_url, title, summary, source, curated, quality, embedding)
           SELECT 'resource', u.url, u.title, u.title, 'github:test/list', true, 0.75, u.emb::vector
             FROM unnest($1::text[], $2::text[], $3::text[]) AS u(url, title, emb) RETURNING id`,
          [[0, 1, 2].map((i) => `${PREFIX}curated/${m}/${i}`), [0, 1, 2].map((i) => `${m} curated guide${i}`), vecs.map(toVec)],
        )
      ).map((r) => r.id);
      const goalId = await newGoal(`${m} ${n}`);
      const run = await research(goalId, { fetchers: fixtures(null) });
      // plan + 1 enrich batch (20 new items) = 2: nothing left for the 3 linked curated items.
      expect(run).toMatchObject({ status: "succeeded", llm_calls: 2 });
      expect(run.trace.curatedEnriched).toBe(0);
      expect(run.progress).toMatchObject({ stage: "done", llmCalls: 2, llmBudget: 2 });
      const linked = await q<{ learn: string | null }>(
        `SELECT ci.learn FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1 AND ci.id = ANY($2)`,
        [goalId, ids],
      );
      expect(linked).toHaveLength(3);
      expect(linked.every((x) => x.learn === null)).toBe(true);
    } finally {
      delete process.env.MAX_LLM_CALLS;
    }
  });

  it("job goals: createGoalFromJob stores context; the PLAN prompt includes it and asks for an interview topic", async () => {
    const firstLine = `${TAG}job Senior Backend Engineer, Payments Platform team at ACME Corporation, remote within Europe, full time`;
    const jobText = `\n   \n  ${firstLine}\nWe need strong Rust and PostgreSQL, Kafka streaming, gRPC services and Kubernetes ops.`;
    const goalId = await createGoalFromJob(LOCAL_USER, { jobText, level: "advanced" });
    const [goal] = await q<{ title: string; context: string; level: string; has_emb: boolean }>(
      `SELECT title, context, level, embedding IS NOT NULL AS has_emb FROM goals WHERE id = $1`,
      [goalId],
    );
    expect(goal).toMatchObject({ title: `Prepare for: ${firstLine.slice(0, 80).trim()}`, context: jobText, level: "advanced", has_emb: true });

    vi.mocked(llmObject).mockClear();
    process.env.MAX_LLM_CALLS = "1";
    try {
      const none = async (): Promise<RawItem[]> => [];
      const run = await research(goalId, { fetchers: { arxiv: none, hn: none, youtube: none, searxng: none, wikipedia: none } });
      expect(run).toMatchObject({ status: "succeeded", llm_calls: 1 });
    } finally {
      delete process.env.MAX_LLM_CALLS;
    }
    const prompts = vi.mocked(llmObject).mock.calls.map((c) => c[2]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/^\[\[PLAN\]\]/);
    expect(prompts[0]).toContain("Kafka streaming, gRPC services");
    expect(prompts[0]).toContain('"Interview questions"');
  });

  it("non-academic goal (PLAN academic=false): arXiv is never queried, recorded in trace and on the goal", async () => {
    const seen = { arxiv: [] as string[], hn: [] as string[] };
    const goalId = await newGoal(`${TAG}s hobby ${TAG}t`);
    const run = await research(goalId, { fetchers: fixtures(null, seen) });
    expect(run).toMatchObject({ status: "succeeded", mode: "full" });
    expect(run.trace).toMatchObject({ academic: false, skipped: ["arxiv"] });
    expect(seen.arxiv).toEqual([]);
    expect(seen.hn.length).toBeGreaterThan(0);
    expect(run.trace.fetched["arxiv:fresh"]).toBeUndefined();
    expect(run.trace.fetched["hn:fresh"]).toBeGreaterThan(0); // fresh HN search still runs per topic
    const [g] = await q<{ academic: boolean }>(`SELECT academic FROM goals WHERE id = $1`, [goalId]);
    expect(g.academic).toBe(false);
  });

  it("progressive: each enrichment batch is saved and linked before the next one starts (ready flips early)", async () => {
    const goalId = await newGoal(`${TAG}p1 ${TAG}p2`);
    const linkedAtEnrich: number[] = [];
    const orig = vi.mocked(llmObject).getMockImplementation()!;
    vi.mocked(llmObject).mockImplementation(async (schema, system, prompt) => {
      if (prompt.startsWith("[[ENRICH")) {
        linkedAtEnrich.push((await q<{ n: number }>(`SELECT count(*)::int AS n FROM goal_items WHERE goal_id = $1`, [goalId]))[0].n);
      }
      return orig(schema, system, prompt);
    });
    try {
      process.env.ENRICH_BATCH = "5";
      const run = await research(goalId, { fetchers: fixtures(null) });
      expect(run.status).toBe("succeeded");
    } finally {
      delete process.env.ENRICH_BATCH;
      vi.mocked(llmObject).mockImplementation(orig);
    }
    expect(linkedAtEnrich.length).toBeGreaterThanOrEqual(3);
    expect(linkedAtEnrich.slice(0, 3)).toEqual([0, 5, 10]); // batch k's items are stored before batch k+1 is summarized
  });

  it("pregen starts mid-run (when the goal is ready), before the last enrichment batch", async () => {
    const goalId = await newGoal(`${TAG}q1 ${TAG}q2`);
    const vi_ = vi.mocked(llmObject);
    vi_.mockClear();
    insert.mockClear();
    process.env.ENRICH_BATCH = "5";
    process.env.DEEPDIVE_PREGEN = "4";
    try {
      const run = await research(goalId, { fetchers: fixtures(null) });
      expect(run.trace.deepdivesQueued).toBe(4);
    } finally {
      delete process.env.ENRICH_BATCH;
      delete process.env.DEEPDIVE_PREGEN;
    }
    const enrichOrders = vi_.mock.calls.flatMap((c, i) => (String(c[2]).startsWith("[[ENRICH") ? [vi_.mock.invocationCallOrder[i]] : []));
    // one batched insert per pregen wave: one call order per queued job
    const pregenOrders = insert.mock.calls.flatMap((c, i) => (c[0] === "deepdive" ? c[1].map(() => insert.mock.invocationCallOrder[i]) : []));
    expect(pregenOrders).toHaveLength(4);
    expect(Math.min(...pregenOrders)).toBeLessThan(Math.max(...enrichOrders)); // half the cap queued mid-run
  });

  it("no emoji in stored cards (titles, summaries, key points, flow, quizzes)", async () => {
    const goalId = await newGoal(`${TAG}e1 ${TAG}e2`);
    const f = async (q0: string): Promise<RawItem[]> => {
      const topic = q0.split(" ")[0];
      return Array.from({ length: 4 }, (_, i) => ({
        type: "article" as const, source: "fixture", url: `${PREFIX}emoji/${topic}/${i}`, title: `🚀 ${topic} launch${i} 📂`,
        text: `🧠 ${topic} ${topic} lesson about rocket${i}x rocket${i}y ✨. Engines burn fuel 🔥 to make thrust.`,
      }));
    };
    const none = async (): Promise<RawItem[]> => [];
    await research(goalId, { fetchers: { arxiv: f, hn: none, youtube: none, searxng: none, wikipedia: none } });
    const rows = await q<{ t: string }>(
      `SELECT concat_ws(' ', ci.title, ci.summary, ci.about, ci.learn, array_to_string(ci.key_points, ' '), array_to_string(ci.flow, ' '),
              (SELECT string_agg(qq.question || ' ' || array_to_string(qq.choices, ' ') || ' ' || qq.explanation, ' ') FROM quiz_questions qq WHERE qq.item_id = ci.id)) AS t
         FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1`,
      [goalId],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.t).join(" ")).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(rows.map((r) => r.t).join(" ")).toMatch(/launch0/);
  });

  it("site chrome never reaches stored cards; an item with nothing else left is not stored", async () => {
    const goalId = await newGoal(`${TAG}k1 ${TAG}k2`);
    const junk = "× Start Your Journey With DASCA By Creating An Account Today. Register for your DASCA Credential. Manage your credentials anytime. Account Login Remember Password Forgot Password?";
    const items = (topic: string): RawItem[] => [
      ...Array.from({ length: 5 }, (_, i) => ({
        type: "article" as const, source: "fixture", url: `${PREFIX}junk/${topic}/${i}`, title: `${topic} metric${i}`,
        text: `${junk}\n${topic} ${topic} lesson about metric${i}x metric${i}y. We use cookies to improve your experience.`,
      })),
      { type: "article" as const, source: "fixture", url: `${PREFIX}junk/${topic}/login`, title: `${topic} ${topic} ${topic} Sign in`, text: junk },
    ];
    const f = async (q0: string) => items(q0.split(" ")[0]);
    const none = async (): Promise<RawItem[]> => [];
    const run = await research(goalId, { fetchers: { arxiv: f, hn: none, youtube: none, searxng: none, wikipedia: none } });
    expect(run.status).toBe("succeeded");
    expect(run.trace.junkDropped).toBe(2); // the two login-only items
    const rows = await q<{ title: string; summary: string; about: string | null; key_points: string[] }>(
      `SELECT ci.title, ci.summary, ci.about, ci.key_points FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1`,
      [goalId],
    );
    expect(rows).toHaveLength(10);
    const all = rows.map((r) => [r.summary, r.about, ...r.key_points].join(" ")).join(" ");
    expect(all).not.toMatch(/DASCA|password|account|cookies|×/i);
    expect(rows.every((r) => /lesson about metric/.test(r.summary))).toBe(true);
  });

  it("same corpus for a new goal: library items are linked, nothing duplicated, no fetch needed", async () => {
    const before = await countItems();
    const goalId = await newGoal(`${A} ${B} ${C}`);
    const boom = async (): Promise<RawItem[]> => { throw new Error("must not fetch"); };
    const run = await research(goalId, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom, wikipedia: boom } });
    expect(run).toMatchObject({ status: "succeeded", mode: "full", items_added: 0, llm_calls: 1 + 3 }); // plan + 3 scenes
    expect(run.items_linked).toBeGreaterThanOrEqual(30);
    expect(run.trace.rounds).toBe(0);
    expect(await countItems()).toBe(before);
  });

  it("library mode: goal with a plan and enough coverage per topic ⇒ 0 LLM calls", async () => {
    const [{ topics }] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [firstGoal]);
    const goalId = await newGoal(`${A} library ${TAG}`, topics);
    const boom = async (): Promise<RawItem[]> => { throw new Error("must not fetch"); };
    const run = await research(goalId, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom, wikipedia: boom } });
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
    await runResearch(r.id, { fetchers: { arxiv: boom, hn: boom, youtube: boom, searxng: boom, wikipedia: boom } });
    const [run] = await q<{ status: string; llm_calls: number; trace: unknown }>(`SELECT * FROM research_runs WHERE id = $1`, [r.id]);
    expect(run).toMatchObject({ status: "running", llm_calls: 0, trace: null });
  });
});

describe("requestResearch", () => {

  it("sends one attempt with a 1h expiry; 409 while active, 429 within cooldown", async () => {
    const goalId = await newGoal(`enqueue ${TAG}`);
    const first = await requestResearch(goalId);
    expect("runId" in first).toBe(true);
    const [{ progress }] = await q<{ progress: ResearchProgress }>(`SELECT progress FROM research_runs WHERE goal_id = $1`, [goalId]);
    expect(progress).toMatchObject({ stage: "queued", llmCalls: 0, round: 0, fetched: {} });
    expect(send).toHaveBeenLastCalledWith("research", { runId: "runId" in first ? first.runId : "" }, { retryLimit: 0, expireInSeconds: 3600, priority: 0 });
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
    const [run] = await q<{ status: string; error: string; error_detail: string }>(`SELECT status, error, error_detail FROM research_runs WHERE goal_id = $1`, [goalId]);
    // learners see a plain sentence; the technical cause is kept separately
    expect(run).toMatchObject({ status: "failed", error: "Couldn't start research right now. Try again in a minute.", error_detail: "enqueue failed: boss down" });
    expect("runId" in (await requestResearch(goalId))).toBe(true);
  });

  it("stale queued/running rows (>1h, e.g. crashed worker) are reaped instead of locking the goal", async () => {
    const goalId = await newGoal(`stale ${TAG}`);
    const [old] = await q<{ id: string }>(
      `INSERT INTO research_runs (goal_id, status, created_at) VALUES ($1, 'running', now() - interval '2 hours') RETURNING id`,
      [goalId],
    );
    expect("runId" in (await requestResearch(goalId))).toBe(true);
    const [run] = await q<{ status: string; error: string; error_detail: string }>(`SELECT status, error, error_detail FROM research_runs WHERE id = $1`, [old.id]);
    expect(run).toMatchObject({ status: "failed", error: "Research was interrupted. Try again.", error_detail: "worker lost" });
  });
});
