import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { stopBoss } from "@/lib/research/enqueue";
import { videoFile } from "@/lib/media";
import { sweepMedia } from "@/lib/storage";
import { DELETE as deleteGoalRoute } from "@/app/api/goals/[id]/route";
import { POST as resetRoute } from "@/app/api/goals/[id]/reset/route";
import { GET as storageRoute } from "@/app/api/storage/route";
import { POST as cleanupRoute } from "@/app/api/storage/cleanup/route";
import { POST as wipeRoute } from "@/app/api/data/wipe/route";

// Route handlers need a session: these tests run as the single-user era's 'local' owner.
vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));


const send = vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
const TAG = "zstoragetest";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const count = async (sql: string, params: unknown[] = []) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))[0].n;

async function goal(title: string) {
  return (await q<{ id: string }>(`INSERT INTO goals (user_id, title) VALUES ($1, $2) RETURNING id`, [LOCAL_USER, `${TAG} ${title}`]))[0].id;
}
// fetched_at in the past: research runs left 'running' by other test files must not shield these items from GC.
async function item(name: string, curated = false) {
  return (await q<{ id: string }>(
    `INSERT INTO content_items (type, canonical_url, title, summary, source, curated, fetched_at)
     VALUES ('article', $1, $2, 'summary text', 'fixture', $3, now() - interval '2 days') RETURNING id`,
    [`https://${TAG}.example/${name}`, `${TAG} ${name}`, curated],
  ))[0].id;
}
const link = (goalId: string, itemId: string) => q(`INSERT INTO goal_items (goal_id, item_id, relevance, topic) VALUES ($1, $2, 0.9, 't')`, [goalId, itemId]);
async function animation(goalId: string | null, itemId: string | null) {
  const [{ id }] = await q<{ id: string }>(
    `INSERT INTO animations (goal_id, item_id, topic, title, scene, render_status) VALUES ($1, $2, 't', 'a', '{}', 'ready') RETURNING id`,
    [goalId, itemId],
  );
  writeFileSync(videoFile(id), Buffer.alloc(1000));
  return id;
}

beforeAll(() => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  process.env.MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "primer-media-"));
  mkdirSync(path.join(process.env.MEDIA_DIR, "anim"));
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE title LIKE $1`, [`${TAG}%`]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`%${TAG}%`]);
  await stopBoss();
  await pool.end();
});

describe("DELETE /api/goals/[id]", () => {
  it("cascades the goal, GCs what only it used (MP4s removed); shared and curated items untouched", async () => {
    const a = await goal("a");
    const b = await goal("b");
    const own = await item("own");
    const shared = await item("shared");
    const curated = await item("curated", true);
    for (const i of [own, shared, curated]) await link(a, i);
    await link(b, shared);
    await q(`INSERT INTO deepdives (item_id, status) VALUES ($1, 'ready'), ($2, 'ready')`, [own, shared]);
    await q(`INSERT INTO quiz_questions (item_id, question, choices, answer_index) VALUES ($1, 'q?', '{x,y}', 0)`, [own]);
    await q(`INSERT INTO interactions (user_id, goal_id, item_id, kind) VALUES ($1, $2, $3, 'view'), ($1, $4, $3, 'view')`, [LOCAL_USER, a, shared, b]);
    const topicAnim = await animation(a, null);
    const itemAnim = await animation(null, own);
    const sharedAnim = await animation(null, shared);

    const res = await deleteGoalRoute(new Request("http://t", { method: "DELETE" }), ctx(a));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Object.keys(body.freed).sort()).toEqual(["animations", "bytes", "deepdives", "items"]);
    // >=: other test files may leave unlinked items behind; the exact rows are checked below.
    expect(body.freed.items).toBeGreaterThanOrEqual(1);
    expect(body.freed.deepdives).toBeGreaterThanOrEqual(1);
    expect(body.freed.animations).toBeGreaterThanOrEqual(2);
    expect(body.freed.bytes).toBeGreaterThanOrEqual(2000);

    expect(existsSync(videoFile(topicAnim))).toBe(false);
    expect(existsSync(videoFile(itemAnim))).toBe(false);
    expect(existsSync(videoFile(sharedAnim))).toBe(true);
    expect(await count(`goals WHERE id = $1`, [a])).toBe(0);
    expect(await count(`content_items WHERE id = $1`, [own])).toBe(0);
    expect(await count(`quiz_questions WHERE item_id = $1`, [own])).toBe(0);
    expect(await count(`content_items WHERE id = ANY($1::uuid[])`, [[shared, curated]])).toBe(2);
    expect(await count(`deepdives WHERE item_id = $1`, [shared])).toBe(1);
    expect(await count(`goal_items WHERE goal_id = $1`, [b])).toBe(1);
    expect(await count(`interactions WHERE goal_id = $1`, [b])).toBe(1);

    const again = await deleteGoalRoute(new Request("http://t", { method: "DELETE" }), ctx(a));
    expect(again.status).toBe(404);
    expect((await again.json()).code).toBe("not_found");
    expect((await deleteGoalRoute(new Request("http://t", { method: "DELETE" }), ctx("nope"))).status).toBe(404);
  });
});

describe("POST /api/goals/[id]/reset", () => {
  it("clears that goal's progress only; content stays", async () => {
    const a = await goal("reset-a");
    const b = await goal("reset-b");
    const i = await item("reset-item");
    await link(a, i);
    await link(b, i);
    await q(`INSERT INTO interactions (user_id, goal_id, item_id, kind) VALUES ($1, $2, $4, 'view'), ($1, $2, $4, 'got_it'), ($1, $3, $4, 'view')`, [LOCAL_USER, a, b, i]);

    expect((await resetRoute(new Request("http://t", { method: "POST", body: "{}" }), ctx(a))).status).toBe(415);
    const res = await resetRoute(new Request("http://t", json({})), ctx(a));
    expect(await res.json()).toEqual({ ok: true });
    expect(await count(`interactions WHERE goal_id = $1`, [a])).toBe(0);
    expect(await count(`interactions WHERE goal_id = $1`, [b])).toBe(1);
    expect(await count(`goal_items WHERE goal_id = $1`, [a])).toBe(1);
    expect((await resetRoute(new Request("http://t", json({})), ctx("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });
});

describe("storage", () => {
  it("GET /api/storage reports counts and sizes", async () => {
    const s = await (await storageRoute(new Request("http://t"))).json();
    for (const k of ["goals", "items", "curatedItems", "deepdives", "animations", "mediaBytes", "dbBytes"]) expect(typeof s[k]).toBe("number");
    expect(s.dbBytes).toBeGreaterThan(0);
    expect(s.items).toBeGreaterThanOrEqual(s.curatedItems);
  });

  it("POST /api/storage/cleanup: unlinked items, orphan animations + MP4s, old cache and old runs (not a goal's latest)", async () => {
    expect((await cleanupRoute(new Request("http://t", { method: "POST" }))).status).toBe(415);
    const g = await goal("cleanup");
    const kept = await item("kept");
    await link(g, kept);
    const orphan = await item("orphan");
    const curated = await item("lonely-curated", true);
    const orphanAnim = await animation(null, null);
    const stray = videoFile("11111111-1111-4111-8111-111111111111");
    writeFileSync(stray, Buffer.alloc(500));
    await q(`INSERT INTO query_cache (query_hash, connector, results, fetched_at) VALUES
             ('${TAG}old', 'x', '[]', now() - interval '8 days'), ('${TAG}new', 'x', '[]', now())`);
    const runs = await q<{ id: string }>(
      `INSERT INTO research_runs (goal_id, status, created_at) VALUES ($1, 'succeeded', now() - interval '200 days'),
              ($1, 'succeeded', now() - interval '100 days') RETURNING id`, [g]);
    const lonely = await goal("cleanup-old-only");
    await q(`INSERT INTO research_runs (goal_id, status, created_at) VALUES ($1, 'failed', now() - interval '300 days')`, [lonely]);

    const body = await (await cleanupRoute(new Request("http://t", json({})))).json();
    expect(body.ok).toBe(true);
    expect(body.freed.items).toBeGreaterThanOrEqual(1);
    expect(body.freed.animations).toBeGreaterThanOrEqual(1);
    expect(body.freed.cacheRows).toBeGreaterThanOrEqual(1);
    expect(body.freed.runs).toBeGreaterThanOrEqual(1);
    expect(body.freed.bytes).toBeGreaterThanOrEqual(1500);

    expect(await count(`content_items WHERE id = $1`, [orphan])).toBe(0);
    expect(await count(`content_items WHERE id = ANY($1::uuid[])`, [[kept, curated]])).toBe(2);
    expect(await count(`animations WHERE id = $1`, [orphanAnim])).toBe(0);
    expect(existsSync(videoFile(orphanAnim))).toBe(false);
    expect(existsSync(stray)).toBe(false);
    expect(await count(`query_cache WHERE query_hash LIKE $1`, [`${TAG}%`])).toBe(1);
    expect(await count(`research_runs WHERE id = $1`, [runs[0].id])).toBe(0);
    expect(await count(`research_runs WHERE id = $1`, [runs[1].id])).toBe(1); // the goal's latest
    expect(await count(`research_runs WHERE goal_id = $1`, [lonely])).toBe(1);
  });
});

describe("read-only media (the app's Docker mount)", () => {
  it("counts orphaned MP4s and hands their removal to the worker's media-gc job", async () => {
    const dir = path.join(process.env.MEDIA_DIR!, "anim");
    const stray = videoFile("22222222-2222-4222-8222-222222222222");
    writeFileSync(stray, Buffer.alloc(300));
    chmodSync(dir, 0o555);
    try {
      expect(await sweepMedia()).toBe(300);
    } finally {
      chmodSync(dir, 0o755);
    }
    expect(existsSync(stray)).toBe(true);
    expect(send).toHaveBeenCalledWith("media-gc", {}, expect.anything());
    send.mockClear();
    expect(await sweepMedia()).toBe(300); // the worker (writable mount) removes it
    expect(existsSync(stray)).toBe(false);
  });
});

describe("POST /api/data/wipe (test DB only)", () => {
  it("needs the exact confirmation; removes the caller's data and media, keeps the curated library", async () => {
    const g = await goal("wipe");
    const i = await item("wipe-item");
    const c = await item("wipe-curated", true);
    await link(g, i);
    await link(g, c);
    await q(`INSERT INTO resumes (user_id, data) VALUES ($1, '{}') ON CONFLICT (user_id) DO NOTHING`, [LOCAL_USER]);
    const anim = await animation(g, null);
    const curatedBefore = await count(`content_items WHERE curated`);

    const bad = await wipeRoute(new Request("http://t", json({ confirm: "yes" })));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'Type "DELETE MY DATA" to confirm.', code: "invalid_confirm" });
    expect(await count(`goals WHERE id = $1`, [g])).toBe(1);
    expect((await wipeRoute(new Request("http://t", { method: "POST", body: JSON.stringify({ confirm: "DELETE MY DATA" }) }))).status).toBe(415);

    expect(await (await wipeRoute(new Request("http://t", json({ confirm: "DELETE MY DATA" })))).json()).toEqual({ ok: true });
    // only the caller's data: other users' goals (other test files) stay
    expect(await count(`goals WHERE user_id = $1`, [LOCAL_USER])).toBe(0);
    expect(await count(`interactions WHERE user_id = $1`, [LOCAL_USER])).toBe(0);
    expect(await count(`resumes WHERE user_id = $1`, [LOCAL_USER])).toBe(0);
    expect(await count(`research_runs r WHERE NOT EXISTS (SELECT 1 FROM goals g WHERE g.id = r.goal_id)`)).toBe(0);
    expect(await count(`content_items WHERE id = $1`, [i])).toBe(0); // only this goal used it: GC'd
    expect(await count(`content_items WHERE curated`)).toBe(curatedBefore);
    expect(await count(`content_items WHERE id = $1`, [c])).toBe(1);
    expect(existsSync(videoFile(anim))).toBe(false);
    expect(send).not.toHaveBeenCalled(); // media dir is writable here: no worker hand-off
  });
});
