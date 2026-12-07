process.env.RESEARCH_DAILY_CAP = "1000";

import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi, afterEach } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { runResearch } from "@/lib/research/pipeline";
import { REAP_STALE_JOBS_SQL, stopBoss } from "@/lib/research/enqueue";
import { renderAnimation, requeueStaleVideos, sidecar as animator, writeAnimation } from "@/lib/animate";
import { runDeepDive } from "@/lib/research/deepdive-job";
import { GET as videoRoute } from "@/app/api/animations/[id]/video/route";
import { GET as getDeep, POST as postDeep } from "@/app/api/items/[id]/deepdive/route";
import { POST as postGoal } from "@/app/api/goals/route";
import { GET as getGoal } from "@/app/api/goals/[id]/route";
import { getFeed } from "@/lib/feed";
import type { DeepDive, RawItem, ResearchTrace, StoredTopic, VideoStatus } from "@/lib/types";

// Route handlers need a session: these tests run as the single-user era's 'local' owner.
vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));


const TAG = "zltest"; // constant: fresh primer_test DB per run; hash embeddings see the same tokens every run
process.env.MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "primer-media-"));
// Never hand jobs to a live worker: capture sends instead.
const send = vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
const insert = vi.spyOn(PgBoss.prototype, "insert").mockResolvedValue(null);

const fixture = (seen: string[] = []) => async (query: string): Promise<RawItem[]> => {
  seen.push(query);
  const topic = query.split(" ")[0];
  return Array.from({ length: 6 }, (_, i) => ({
    type: "article" as const, source: "fixture", url: `https://example.test/${TAG}/${topic}/${i}`, title: `${topic} part${i}`,
    text: `${topic} ${topic} lesson about step${i}x step${i}y. The ${topic} idea is explained with care.`,
  }));
};
const none = async (): Promise<RawItem[]> => [];
async function goal(title: string, level = "intermediate") {
  const [g] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level) VALUES ($1, $2, $3) RETURNING id`, [LOCAL_USER, title, level]);
  return g.id;
}
async function research(goalId: string, fetchers: Parameters<typeof runResearch>[1]) {
  const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(r.id, fetchers);
  return (await q<{ id: string; status: string; llm_calls: number; trace: ResearchTrace }>(`SELECT * FROM research_runs WHERE id = $1`, [r.id]))[0];
}
const withEnv = async <T>(env: Record<string, string>, fn: () => Promise<T>) => {
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (body: unknown = {}) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(() => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE title LIKE $1`, [`%${TAG}%`]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://example.test/${TAG}/%`]);
  await stopBoss();
  await pool.end();
});

describe("educator planning", () => {
  it("stores objectives; beginners get arXiv only for research-y topics", async () => {
    const seen: string[] = [];
    const goalId = await goal(`${TAG}b1 ${TAG}b2 research`, "beginner");
    const run = await research(goalId, { fetchers: { arxiv: fixture(seen), hn: fixture(), youtube: none, searxng: none, wikipedia: none } });
    expect(run.status).toBe("succeeded");
    const [{ topics }] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [goalId]);
    expect(topics.map((t) => t.objectives)).toEqual(topics.map((t) => [`Explain ${t.name}`, `Apply ${t.name} to an example`]));
    expect(run.trace.skipped).toContain("arxiv:beginner");
    // Only the research-y topic ("research") was sent to arXiv.
    expect([...new Set(seen.map((x) => x.split(" ")[0]))]).toEqual(["research"]);
  });
});

describe("animations", () => {
  it("one scene per topic within MAX_ANIMATIONS and the LLM budget", async () => {
    const g1 = await goal(`${TAG}c1 ${TAG}c2 ${TAG}c3`);
    const r1 = await withEnv({ MAX_ANIMATIONS: "2" }, () => research(g1, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    expect(r1.trace.animations).toBe(2);
    expect(r1.llm_calls).toBe(1 + 1 + 2); // plan + 1 enrich batch (18 items) + 2 scenes
    const rows = await q<{ topic: string; scene: { steps: unknown[] }; render_status: string }>(`SELECT topic, scene, render_status FROM animations WHERE goal_id = $1 ORDER BY topic`, [g1]);
    expect(rows.map((r) => r.topic)).toEqual([`${TAG}c1`, `${TAG}c2`]); // curriculum order
    expect(rows.every((r) => r.scene.steps.length > 0 && r.render_status === "none")).toBe(true);

    const g2 = await goal(`${TAG}d1 ${TAG}d2 ${TAG}d3`);
    const r2 = await withEnv({ MAX_LLM_CALLS: "3" }, () => research(g2, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    expect(r2.llm_calls).toBe(3);
    expect(r2.trace).toMatchObject({ animations: 1, budgetExhausted: true });
  });

  it("enrichment keeps a reserve so scenes still get calls when batches would eat the budget", async () => {
    const goalId = await goal(`${TAG}r1 ${TAG}r2 ${TAG}r3`);
    const run = await withEnv({ MAX_LLM_CALLS: "6", ENRICH_BATCH: "4" }, () =>
      research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    // 18 items / 4 per batch = 5 batches wanted; reserve = min(3 scenes, 6 - 4) = 2 ⇒ plan + 3 batches + 2 scenes.
    expect(run.llm_calls).toBe(6);
    expect(run.trace).toMatchObject({ animations: 2, enriched: 12, fallback: 6 });
  });

  // One visual-topic run with a queued Manim job; each test renders it with a scripted sidecar.
  async function manimJob(title: string) {
    const goalId = await goal(title);
    send.mockClear();
    const run = await withEnv({ ANIMATOR_URL: "http://animator.test", MAX_ANIMATIONS: "1" }, () =>
      research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    const [anim] = await q<{ id: string; manim_code: string; manim_request: string; render_status: string }>(
      `SELECT id, manim_code, manim_request, render_status FROM animations WHERE goal_id = $1`, [goalId]);
    return { run, anim };
  }
  type Reply = { status: number; body?: object };
  function sidecar(replies: Reply[]) {
    const codes: string[] = [];
    vi.spyOn(animator, "post").mockImplementation(async (_url: string, body: string) => {
      codes.push(JSON.parse(body).code);
      const r = replies.shift()!;
      return r.status === 200
        ? new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 1, 2, 3, 4]), { status: 200, headers: { "content-type": "video/mp4" } })
        : Response.json(r.body ?? {}, { status: r.status });
    });
    return codes;
  }
  // Plays both workers: 'animate' (LLM writes/fixes the code) and 'render' (sidecar) until the row settles.
  const render = (id: string, env: Record<string, string> = { ANIMATOR_URL: "http://animator.test" }) => withEnv(env, async () => {
    for (let i = 0; i < 10; i++) {
      const [r] = await q<{ render_status: string; write: boolean }>(`SELECT render_status, (manim_code IS NULL OR needs_fix) AS write FROM animations WHERE id = $1`, [id]);
      if (r.render_status !== "queued") return;
      await (r.write ? writeAnimation(id) : renderAnimation(id, { busyWaitMs: 1 }));
    }
  });
  const runCalls = async (id: string) => (await q<{ llm_calls: number }>(`SELECT llm_calls FROM research_runs WHERE id = $1`, [id]))[0].llm_calls;
  const animRow = async (id: string) =>
    (await q<{ render_status: string; render_error: string | null; video_path: string | null }>(`SELECT render_status, render_error, video_path FROM animations WHERE id = $1`, [id]))[0];

  it("Manim: PROMPT.md few-shot request → 'render' job; a 422 goes back to 'animate' once as the retry turn, then it renders", async () => {
    const { run, anim } = await manimJob(`${TAG}matrix vectors ${TAG}m2`);
    expect(run.trace).toMatchObject({ animations: 1, manimQueued: 1 });
    expect(anim.render_status).toBe("queued");
    expect(anim.manim_code).toMatch(/^from manim import \*[\s\S]*class Explainer\(Scene\)/);
    expect(anim.manim_request).toMatch(/^\[\[MANIM\]\]\nTopic: .*Learner level: intermediate/);
    expect(send).toHaveBeenCalledWith("render", { animationId: anim.id }, { retryLimit: 0, expireInSeconds: 1800 });
    expect((await videoRoute(new Request("http://t"), ctx(anim.id))).status).toBe(404); // not rendered yet

    const codes = sidecar([{ status: 422, body: { error: "render failed", stderr_tail: "NameError: name 'Foo' is not defined" } }, { status: 200 }]);
    const before = await runCalls(run.id);
    // render-only step: no LLM call, the error is handed back through the row to the 'animate' (LLM) job
    send.mockClear();
    await withEnv({ ANIMATOR_URL: "http://animator.test" }, () => renderAnimation(anim.id));
    expect((await q(`SELECT render_status, needs_fix FROM animations WHERE id = $1`, [anim.id]))[0]).toEqual({ render_status: "queued", needs_fix: true });
    expect(send).toHaveBeenCalledWith("animate", { animationId: anim.id }, { retryLimit: 0, expireInSeconds: 1800 });
    expect(await runCalls(run.id)).toBe(before);
    // the LLM side has no sidecar (host worker, WORKER_ROLE=llm): it rewrites and queues 'render' again
    await withEnv({ ANIMATOR_URL: "", WORKER_ROLE: "llm" }, () => writeAnimation(anim.id));
    expect(send).toHaveBeenLastCalledWith("render", { animationId: anim.id }, { retryLimit: 0, expireInSeconds: 1800 });
    await render(anim.id);
    expect(await animRow(anim.id)).toEqual({ render_status: "ready", render_error: null, video_path: `anim/${anim.id}.mp4` });
    expect((await q(`SELECT attempt, started_at IS NOT NULL AS s, finished_at >= started_at AS f FROM animations WHERE id = $1`, [anim.id]))[0]).toEqual({ attempt: 1, s: true, f: true });
    expect(codes).toHaveLength(2);
    expect(codes[1]).toContain("# fixed"); // the mock answered the retry turn ("failed with: …")
    expect(await runCalls(run.id)).toBe(before + 1); // the fix call is charged to the run's budget
    expect(readFileSync(path.join(process.env.MEDIA_DIR!, "anim", `${anim.id}.mp4`)).length).toBe(12);

    // video route: 200 full, 206 range, 404 for bad/unknown ids
    const full = await videoRoute(new Request("http://t"), ctx(anim.id));
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    expect((await full.arrayBuffer()).byteLength).toBe(12);
    const part = await videoRoute(new Request("http://t", { headers: { range: "bytes=4-7" } }), ctx(anim.id));
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 4-7/12");
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([102, 116, 121, 112]);
    expect((await videoRoute(new Request("http://t"), ctx("../../etc/passwd"))).status).toBe(404);
    expect((await videoRoute(new Request("http://t"), ctx("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });

  it("render: stops when the same error repeats (one fix spent)", async () => {
    const { run, anim } = await manimJob(`${TAG}s1 matrix rank`);
    const err = { status: 422, body: { stderr_tail: "Traceback ...\nValueError: bad shape" } };
    const codes = sidecar([err, err]);
    const before = await runCalls(run.id);
    await render(anim.id);
    const row = await animRow(anim.id);
    expect(row.render_status).toBe("failed");
    expect(row.render_error).toContain("same error repeated");
    expect(codes).toHaveLength(2);
    expect(await runCalls(run.id)).toBe(before + 1);
  });

  it("render: at most 2 retries; a 400 feeds back `error`; 503 waits without an LLM call", async () => {
    const { run, anim } = await manimJob(`${TAG}t1 matrix trace`);
    const codes = sidecar([
      { status: 503, body: { error: "renderer busy" } },
      { status: 400, body: { error: "validation failed: import os" } },
      { status: 422, body: { stderr_tail: "E2" } },
      { status: 422, body: { stderr_tail: "E3" } },
    ]);
    const before = await runCalls(run.id);
    await render(anim.id);
    const row = await animRow(anim.id);
    expect(row.render_status).toBe("failed");
    expect(row.render_error).toContain("E3");
    expect(codes).toHaveLength(4); // busy retry + first try + 2 fixes
    expect(await runCalls(run.id)).toBe(before + 2);
  });

  it("render: no budget left for a fix ⇒ failed with the sidecar error", async () => {
    const { run, anim } = await manimJob(`${TAG}g1 gradient descent`);
    await q(`UPDATE research_runs SET llm_calls = 10 WHERE id = $1`, [run.id]);
    sidecar([{ status: 422, body: { error: "render failed", stderr_tail: "SyntaxError: invalid syntax" } }]);
    await render(anim.id);
    const row = await animRow(anim.id);
    expect(row.render_status).toBe("failed");
    expect(row.render_error).toContain("SyntaxError");
  });
});

describe("deep dive", () => {
  let itemA = "";
  let itemB = "";
  beforeAll(async () => {
    const goalId = await goal(`${TAG}e1 ${TAG}e2`);
    await research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } });
    const items = await q<{ id: string }>(
      `SELECT gi.item_id AS id FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1 ORDER BY ci.canonical_url LIMIT 2`,
      [goalId],
    );
    [itemA, itemB] = items.map((i) => i.id);
  });

  it("POST: 415 non-JSON, 404 unknown, 202 queued and idempotent (one job)", async () => {
    expect((await postDeep(new Request("http://t", { method: "POST" }), ctx(itemA))).status).toBe(415);
    expect((await postDeep(new Request("http://t", json()), ctx("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await getDeep(new Request("http://t"), ctx(itemA))).status).toBe(200);
    expect((await (await getDeep(new Request("http://t"), ctx(itemA))).json()).status).toBe("none");
    send.mockClear();
    const a = await postDeep(new Request("http://t", json()), ctx(itemA));
    expect([a.status, await a.json()]).toEqual([202, { status: "queued" }]);
    const b = await postDeep(new Request("http://t", json()), ctx(itemA));
    expect([b.status, await b.json()]).toEqual([202, { status: "queued" }]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("deepdive", { itemId: itemA }, { retryLimit: 0, expireInSeconds: 1800, priority: 10 });
  });

  it("worker: grounded article with citations only to sources, no URLs, sanitized mermaid, topic scene reused", async () => {
    await runDeepDive(itemA);
    const r = await (await getDeep(new Request("http://t"), ctx(itemA))).json() as { status: string; article: DeepDive; item: { id: string } };
    expect(r.status).toBe("ready");
    expect(r.item.id).toBe(itemA);
    const a = r.article;
    expect(a.markdown).toContain("## Why it matters");
    expect(a.markdown).not.toMatch(/https?:|example\.com|Purple elephants|\[9\]/);
    expect(a.markdown).toContain("the docs");
    expect([...a.markdown.matchAll(/\[(\d+)\]/g)].every((m) => Number(m[1]) <= a.sources.length)).toBe(true);
    expect(a.sources[0]).toMatchObject({ n: 1, source: "example.test" }); // publisher label, never a connector name
    expect(a.sources.length).toBeGreaterThan(1); // related items via pgvector
    expect(a.mermaid).toBe("flowchart LR\n  A[Start here]\n  B[Read docs]\n  C[Done]\n  A --> B\n  B -->|then| C");
    expect(a.scene?.steps.length).toBeGreaterThan(0);
    expect(a.readMinutes).toBeGreaterThanOrEqual(1);
    expect(a.videos).toEqual([]);
    // slides: the mock's 4 grounded slides survive (emoji stripped), the ungrounded one is dropped
    expect(a.slides.map((x) => x.title).slice(0, 4)).toEqual(["Part 1", "Part 2", "Part 3", "Part 4"]);
    expect(a.slides).toHaveLength(5); // 4 good LLM slides topped up to the contract's minimum with a section slide
    expect(a.slides[4]).toMatchObject({ title: "Why it matters", visual: "none" });
    expect(a.slides.flatMap((x) => x.points).join(" ")).not.toMatch(/Purple elephants/);
    expect(a.slides[0]).toMatchObject({ visual: "flow", focus: 0 });
    expect(a.flow).toHaveLength(3);
    expect(a.videoUrl).toBeNull();
    // cached: POST after ready stays ready without a new job
    send.mockClear();
    expect(await (await postDeep(new Request("http://t", json()), ctx(itemA))).json()).toEqual({ status: "ready" });
    expect(send).not.toHaveBeenCalled();
  });

  it("DEEPDIVE_DAILY_CAP ⇒ 429", async () => {
    const res = await withEnv({ DEEPDIVE_DAILY_CAP: "1" }, () => postDeep(new Request("http://t", json()), ctx(itemB)));
    expect(res.status).toBe(429);
  });

  it("topic without a scene: the job generates one (extra call) and, with the animator, renders an article video", async () => {
    const goalId = await goal(`${TAG}v1 ${TAG}v2`);
    await withEnv({ MAX_ANIMATIONS: "0" }, () => research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    expect(await q(`SELECT 1 FROM animations WHERE goal_id = $1`, [goalId])).toHaveLength(0);
    const [{ id: itemId }] = await q<{ id: string }>(
      `SELECT gi.item_id AS id FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1 ORDER BY ci.canonical_url LIMIT 1`, [goalId]);
    await withEnv({ DEEPDIVE_DAILY_CAP: "100" }, () => postDeep(new Request("http://t", json()), ctx(itemId)));
    send.mockClear();
    await withEnv({ ANIMATOR_URL: "http://animator.test" }, () => runDeepDive(itemId));
    const r = await (await getDeep(new Request("http://t"), ctx(itemId))).json() as { status: string; article: DeepDive };
    expect(r.status).toBe("ready");
    expect(r.article.scene?.steps.length).toBeGreaterThan(0); // generated for the article
    expect(r.article.videoUrl).toBeNull();
    const [anim] = await q<{ id: string; goal_id: string | null; render_status: string; manim_code: string | null; manim_request: string }>(
      `SELECT id, goal_id, render_status, manim_code, manim_request FROM animations WHERE item_id = $1`, [itemId]);
    expect(anim).toMatchObject({ goal_id: null, render_status: "queued", manim_code: null });
    expect(anim.manim_request).toMatch(/^\[\[MANIM\]\]\nTopic: /);
    expect(send).toHaveBeenCalledWith("animate", { animationId: anim.id }, { retryLimit: 0, expireInSeconds: 1800 });
    // render job writes the code itself (article rows are queued without it), then the GET resolves videoUrl live
    vi.spyOn(animator, "post").mockResolvedValue(new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { status: 200 }));
    const status = async () => ((await (await getDeep(new Request("http://t"), ctx(itemId))).json()) as { video: VideoStatus }).video;
    expect(await status()).toMatchObject({ status: "queued", attempt: 0, startedAt: null, message: "Video is waiting its turn." });
    expect((await status()).queuedAt).not.toBeNull();
    // ETA = median of recent write+render durations (the earlier tests' renders made some)
    expect((await status()).etaSeconds).toBeGreaterThanOrEqual(10);
    await withEnv({ ANIMATOR_URL: "", WORKER_ROLE: "llm" }, () => writeAnimation(anim.id)); // host LLM worker writes the code
    expect(send).toHaveBeenLastCalledWith("render", { animationId: anim.id }, { retryLimit: 0, expireInSeconds: 1800 });
    expect((await status()).startedAt).not.toBeNull();
    await withEnv({ ANIMATOR_URL: "http://animator.test" }, () => renderAnimation(anim.id)); // render-only worker
    const after = await (await getDeep(new Request("http://t"), ctx(itemId))).json() as { article: DeepDive; video: VideoStatus };
    expect(after.article.videoUrl).toBe(`/api/animations/${anim.id}/video`);
    expect(after.video).toMatchObject({ status: "ready", etaSeconds: null, message: "Video ready." });
    expect((await q<{ manim_code: string }>(`SELECT manim_code FROM animations WHERE id = $1`, [anim.id]))[0].manim_code).toMatch(/class Explainer\(Scene\)/);
    // the feed's topic animations never include article-level rows
    expect((await getFeed(goalId)).some((c) => c.kind === "animation")).toBe(false);
  });
});

describe("stale job reaper", () => {
  it("fails deep dives orphaned by a dead worker and requeues their videos; leaves fresh and queued ones alone", async () => {
    const goalId = await goal(`${TAG}x1 ${TAG}x2`);
    await research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } });
    const items = (await q<{ id: string }>(`SELECT item_id AS id FROM goal_items WHERE goal_id = $1 ORDER BY item_id LIMIT 3`, [goalId])).map((r) => r.id);
    await q(`INSERT INTO deepdives (item_id, status, updated_at) VALUES ($1, 'running', now() - interval '2 hours'), ($2, 'running', now()), ($3, 'queued', now() - interval '2 hours')`, items);
    const scene = JSON.stringify({ title: "t", elements: [], steps: [] });
    const [old] = await q<{ id: string }>(`INSERT INTO animations (item_id, topic, title, scene, manim_code, render_status, claimed_at) VALUES ($1, 't', 't', $2, 'code', 'rendering', now() - interval '2 hours') RETURNING id`, [items[0], scene]);
    const [lost] = await q<{ id: string }>(`INSERT INTO animations (item_id, topic, title, scene, render_status, render_error) VALUES ($1, 't', 't', $2, 'failed', 'worker lost') RETURNING id`, [items[2], scene]);
    const [fresh] = await q<{ id: string }>(`INSERT INTO animations (item_id, topic, title, scene, render_status, claimed_at, created_at) VALUES ($1, 't', 't', $2, 'rendering', now(), now() - interval '3 hours') RETURNING id`, [items[1], scene]);
    for (const sql of REAP_STALE_JOBS_SQL) await q(sql);
    send.mockClear();
    expect(await requeueStaleVideos()).toBe(2);
    expect(send.mock.calls.map((c) => [c[0], (c[1] as { animationId: string }).animationId]).sort())
      .toEqual([["animate", lost.id], ["render", old.id]].sort()); // no code yet → the LLM job; code → render
    const dd = await q<{ item_id: string; status: string }>(`SELECT item_id, status FROM deepdives WHERE item_id = ANY($1::uuid[])`, [items]);
    expect(Object.fromEntries(dd.map((r) => [r.item_id, r.status]))).toEqual({ [items[0]]: "failed", [items[1]]: "running", [items[2]]: "queued" });
    const an = await q<{ id: string; render_status: string }>(`SELECT id, render_status FROM animations WHERE id = ANY($1::uuid[])`, [[old.id, fresh.id]]);
    expect(Object.fromEntries(an.map((r) => [r.id, r.render_status]))).toEqual({ [old.id]: "queued", [fresh.id]: "rendering" });
    // a render worker that just started has nothing in flight: its fresh 'rendering' rows are orphans too
    expect(await requeueStaleVideos(true)).toBe(1);
    expect((await q(`SELECT render_status FROM animations WHERE id = $1`, [fresh.id]))[0]).toEqual({ render_status: "queued" });
  });
});

describe("pre-generated deep dives", () => {
  it("research queues DEEPDIVE_PREGEN articles in feed order at low priority; not counted by the on-demand cap", async () => {
    const goalId = await goal(`${TAG}w1 ${TAG}w2 ${TAG}w3`);
    send.mockClear();
    insert.mockClear();
    const run = await withEnv({ DEEPDIVE_PREGEN: "8" }, () => research(goalId, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } }));
    expect(run.trace.deepdivesQueued).toBe(8);
    // pregen jobs go out as one batched insert per wave
    const sends = insert.mock.calls.filter((c) => c[0] === "deepdive").flatMap((c) => c[1].map((j) => [c[0], j.data, j] as [string, { itemId: string }, { priority: number }]));
    expect(sends).toHaveLength(8);
    expect(sends.every((c) => c[2].priority === 0)).toBe(true);
    const ids = sends.map((c) => c[1].itemId);
    expect(new Set(ids).size).toBe(8);
    const rows = await q<{ item_id: string; pregen: boolean; status: string }>(`SELECT item_id, pregen, status FROM deepdives WHERE item_id = ANY($1::uuid[])`, [ids]);
    expect(rows.every((r) => r.pregen && r.status === "queued")).toBe(true);
    // the last sends are the next not-yet-queued items of the final feed, in its order
    const feedIds = (await getFeed(goalId, () => 0.5)).flatMap((c) => (c.kind === "item" ? [c.item.id] : []));
    const firstWave = new Set(ids.slice(0, 4));
    expect(ids.slice(4)).toEqual(feedIds.filter((id) => !firstWave.has(id)).slice(0, 4));
    expect((await (await getGoal(new Request("http://t"), ctx(goalId))).json()).deepdives).toEqual({ ready: 0, pending: 8 });

    // on-demand: a pregen-queued item is re-sent at priority 10 (jumps the queue); a new item is not blocked by pregen rows
    send.mockClear();
    const res = await withEnv({ DEEPDIVE_DAILY_CAP: "1" }, () => postDeep(new Request("http://t", json()), ctx(ids[7])));
    expect([res.status, await res.json()]).toEqual([202, { status: "queued" }]);
    expect(send).toHaveBeenCalledWith("deepdive", { itemId: ids[7] }, { retryLimit: 0, expireInSeconds: 1800, priority: 10 });
    const other = feedIds.find((id) => !ids.includes(id))!;
    await q(`DELETE FROM deepdive_requests`); // no on-demand requests in the last 24h
    expect((await withEnv({ DEEPDIVE_DAILY_CAP: "1" }, () => postDeep(new Request("http://t", json()), ctx(other)))).status).toBe(202);

    // the worker finishes one ⇒ ready count moves; running a second time is a no-op (claim)
    await runDeepDive(ids[0]);
    await runDeepDive(ids[0]);
    expect((await (await getGoal(new Request("http://t"), ctx(goalId))).json()).deepdives).toMatchObject({ ready: 1 });
  });
});

describe("goals API", () => {
  const create = (body: object) => postGoal(new Request("http://t", json({ level: "beginner", minutesPerDay: 20, formats: [], ...body })));
  it("autoResearch (default true) enqueues a run; false doesn't; a refused enqueue is reported", async () => {
    send.mockClear();
    const a = await (await create({ title: `${TAG} auto one` })).json();
    expect(a.runId).toEqual(expect.any(String));
    expect(send).toHaveBeenCalledWith("research", { runId: a.runId }, expect.any(Object));
    expect(await (await create({ title: `${TAG} auto two`, autoResearch: false })).json()).toEqual({ id: expect.any(String), runId: null });
    const c = await withEnv({ RESEARCH_DAILY_CAP: "0" }, async () => (await create({ title: `${TAG} auto three` })).json());
    expect(c).toMatchObject({ id: expect.any(String), runId: null, researchError: "You've reached today's research limit. Try again tomorrow." });
  });

  it("ready = at least 5 linked items (usable mid-run)", async () => {
    const empty = await goal(`${TAG} empty`);
    expect((await (await getGoal(new Request("http://t"), ctx(empty))).json()).ready).toBe(false);
    const full = await goal(`${TAG}f1 ${TAG}f2`);
    await research(full, { fetchers: { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none } });
    expect((await (await getGoal(new Request("http://t"), ctx(full))).json()).ready).toBe(true);
  });
});
