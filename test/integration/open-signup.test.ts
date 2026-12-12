import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { stopBoss } from "@/lib/research/enqueue";
import { aiBlock, aiUser, canUseAi, currentAi, OwnAiRequired, parseIdle } from "@/lib/ai-settings";
import { storyDraftJob } from "@/lib/stories";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { GET as getMine, PUT as putMine, DELETE as deleteMine } from "@/app/api/ai/mine/route";
import { GET as aiCurrent } from "@/app/api/ai/current/route";
import { POST as verifyRoute } from "@/app/api/me/verify/route";
import { GET as me } from "@/app/api/me/route";
import { POST as researchRoute } from "@/app/api/goals/[id]/research/route";
import { POST as deepRoute } from "@/app/api/items/[id]/deepdive/route";
import { POST as wipeRoute } from "@/app/api/data/wipe/route";
import { RESUME } from "../unit/resume.test";

const TAG = "zopensignup";
const CODE = "Silver Heron Sings";
const KEY = "sk-own-0123456789abcdefOWNKEY"; // gitleaks:allow (fake test key)
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string) => new Request("http://localhost:3000/x", { headers: { cookie } });
const send = (cookie: string, method: string, body?: unknown) => new Request("http://localhost:3000/x", {
  method, headers: { cookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

type U = { cookie: string; id: string };
async function signUp(email: string, inviteCode?: string): Promise<U> {
  const res = await authPost(new Request("http://localhost:3000/api/auth/sign-up/email", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ name: "x", email, password: "correct horse battery", ...(inviteCode ? { inviteCode } : {}) }),
  }));
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const [{ id }] = await q<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return { cookie, id };
}

let V: U, S: U, itemId: string;
const goals: string[] = [];
const goalFor = async (u: U) => {
  const [{ id }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level) VALUES ($1, $2, 'beginner') RETURNING id`, [u.id, `${TAG} goal`]);
  goals.push(id);
  return id;
};
const draftFor = async (u: U) =>
  (await q<{ id: string }>(`INSERT INTO story_drafts (user_id, resume) VALUES ($1, $2) RETURNING id`, [u.id, JSON.stringify(RESUME)]))[0].id;

beforeAll(async () => {
  process.env.INVITE_CODE = CODE;
  V = await signUp(`v-${TAG}@example.com`, CODE.toLowerCase());
  S = await signUp(`s-${TAG}@example.com`);
  [{ id: itemId }] = await q<{ id: string }>(
    `INSERT INTO content_items (type, canonical_url, title, summary, source) VALUES ('article', $1, $2, 'summary', 'fixture') RETURNING id`,
    [`https://example.com/${TAG}`, `${TAG} article`]);
});
afterEach(() => { process.env.INVITE_CODE = CODE; });
afterAll(async () => {
  delete process.env.INVITE_CODE;
  await q(`DELETE FROM goals WHERE id = ANY($1)`, [goals]);
  await q(`DELETE FROM content_items WHERE id = $1`, [itemId]);
  for (const u of [V, S]) { await q(`DELETE FROM users WHERE id = $1`, [u.id]); await q(`DELETE FROM "user" WHERE id = $1`, [u.id]); }
  await stopBoss();
  await pool.end();
});

describe("open signup: invite code → owner's AI, none → bring your own", () => {
  it("the signup marks the account; /api/me reports it", async () => {
    expect((await (await me(get(V.cookie))).json()).user).toMatchObject({ verified: true });
    expect((await (await me(get(S.cookie))).json()).user).toMatchObject({ verified: false });
  });

  it("an unverified user without their own AI can't start AI work: jobs, research, new deep dives (403 own_ai_required)", async () => {
    expect(await canUseAi(S.id)).toBe(false);
    await expect(storyDraftJob.request(S.id, async () => { throw new Error("insert must not run"); })).rejects.toBeInstanceOf(OwnAiRequired);
    const r = await researchRoute(send(S.cookie, "POST", {}), ctx(await goalFor(S)));
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: "own_ai_required", error: expect.stringContaining("Settings > AI engine") });
    const d = await deepRoute(send(S.cookie, "POST", {}), ctx(itemId));
    expect(d.status).toBe(403);
    expect(await q(`SELECT 1 FROM deepdives WHERE item_id = $1`, [itemId])).toHaveLength(0);
    expect(await (await aiCurrent(get(S.cookie))).json()).toEqual({ provider: null, model: null, own: false });
  });

  it("a worker job runs as its user: unverified without AI fails asking for one, verified uses the owner's engine", async () => {
    const s = await draftFor(S);
    await storyDraftJob.process(s);
    expect(await q(`SELECT status, error_detail FROM story_drafts WHERE id = $1`, [s]))
      .toEqual([{ status: "failed", error_detail: expect.stringContaining("Connect your own AI") }]);
    const v = await draftFor(V);
    await storyDraftJob.process(v);
    expect(await q(`SELECT status FROM story_drafts WHERE id = $1`, [v])).toEqual([{ status: "ready" }]);
    expect((await aiUser.run(V.id, currentAi)).provider).toBe("mock");
  });

  it("own AI: fixed endpoints only, key required and never returned, stored encrypted; then AI work is allowed on it", async () => {
    expect((await putMine(send(S.cookie, "PUT", { endpoint: "openai", model: "some-model" }))).status).toBe(400); // no key yet
    expect((await putMine(send(S.cookie, "PUT", { endpoint: "evil", model: "m", apiKey: KEY }))).status).toBe(400);
    expect((await putMine(send(S.cookie, "PUT", { endpoint: "openai", model: "m", apiKey: KEY, baseUrl: "http://169.254.169.254" }))).status).toBe(400);
    const ok = await putMine(send(S.cookie, "PUT", { endpoint: "openai", model: "some-model", apiKey: KEY }));
    expect(ok.status).toBe(200);
    const view = JSON.stringify(await (await getMine(get(S.cookie))).json());
    expect(view).toContain('"apiKey":"set"');
    expect(view).not.toContain(KEY);
    const [{ value }] = await q<{ value: unknown }>(`SELECT value FROM user_ai_settings WHERE user_id = $1`, [S.id]);
    expect(JSON.stringify(value)).not.toContain(KEY);
    // Same endpoint, no key: the stored one is kept. The worker resolves the user's engine, not the owner's.
    expect((await putMine(send(S.cookie, "PUT", { endpoint: "openai", model: "other-model" }))).status).toBe(200);
    expect(await aiUser.run(S.id, currentAi)).toMatchObject({ provider: "openai-compatible", baseUrl: "https://api.openai.com/v1", apiKey: KEY, model: "other-model", source: "user" });
    expect(await canUseAi(S.id)).toBe(true);
    expect(await (await aiCurrent(get(S.cookie))).json()).toEqual({ provider: "openai-compatible", model: "other-model", own: true });
    expect((await researchRoute(send(S.cookie, "POST", {}), ctx(await goalFor(S)))).status).toBe(202);
    // A verified user has nothing to set up.
    expect((await putMine(send(V.cookie, "PUT", { endpoint: "openai", model: "m", apiKey: KEY }))).status).toBe(403);
  });

  it("removing the engine, and wiping data, drop the key", async () => {
    expect((await deleteMine(send(S.cookie, "DELETE"))).status).toBe(200);
    expect(await canUseAi(S.id)).toBe(false);
    expect((await putMine(send(S.cookie, "PUT", { endpoint: "groq", model: "m", apiKey: KEY }))).status).toBe(200);
    expect((await wipeRoute(send(S.cookie, "POST", { confirm: "DELETE MY DATA" }))).status).toBe(200);
    expect(await q(`SELECT 1 FROM user_ai_settings WHERE user_id = $1`, [S.id])).toHaveLength(0);
  });

  it("AI_WHEN_ACTIVE: the owner's engine only while a worker reports the owner at their computer; own engines unaffected", async () => {
    process.env.AI_WHEN_ACTIVE = "true";
    try {
      await q(`DELETE FROM worker_heartbeats`);
      const r = await researchRoute(send(V.cookie, "POST", {}), ctx(await goalFor(V)));
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ code: "ai_paused", error: expect.stringContaining("paused") });
      const beat = (id: string, active: boolean, ago: string) => q(
        `INSERT INTO worker_heartbeats (id, role, info, seen_at) VALUES ($1, 'all', $2, now() - $3::interval)`, [id, JSON.stringify({ active }), ago]);
      await beat("idle-mac", false, "0 seconds");
      await beat("stale-mac", true, "10 minutes");
      expect(await aiBlock(V.id)).toBe("ai_paused"); // idle now, or active long ago: still paused
      await beat("active-mac", true, "30 seconds");
      expect(await aiBlock(V.id)).toBeNull();
      expect((await researchRoute(send(V.cookie, "POST", {}), ctx(await goalFor(V)))).status).toBe(202);
      await q(`DELETE FROM worker_heartbeats`);
      // An unverified user with their own engine never waits for the owner.
      expect((await putMine(send(S.cookie, "PUT", { endpoint: "xai", model: "m", apiKey: KEY }))).status).toBe(200);
      expect(await aiBlock(S.id)).toBeNull();
      await deleteMine(send(S.cookie, "DELETE"));
    } finally {
      delete process.env.AI_WHEN_ACTIVE;
      await q(`DELETE FROM worker_heartbeats`);
    }
    expect(parseIdle('    | |   "HIDIdleTime" = 2378031875\n')).toBeCloseTo(2.378, 2);
    expect(parseIdle("no such key")).toBeNull();
  });

  it("entering the invite code later verifies the account (wrong code refused)", async () => {
    expect((await verifyRoute(send(S.cookie, "POST", { inviteCode: "nope" }))).status).toBe(403);
    expect(await canUseAi(S.id)).toBe(false);
    expect(await (await verifyRoute(send(S.cookie, "POST", { inviteCode: ` ${CODE} ` }))).json()).toEqual({ verified: true });
    expect(await canUseAi(S.id)).toBe(true);
    expect((await (await me(get(S.cookie))).json()).user).toMatchObject({ verified: true });
  });
});
