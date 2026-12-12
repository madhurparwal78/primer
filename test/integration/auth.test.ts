import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { getAuth, onUserCreated } from "@/lib/auth";
import { stopBoss } from "@/lib/research/enqueue";
import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { GET as me } from "@/app/api/me/route";
import { GET as listGoals, POST as postGoal } from "@/app/api/goals/route";
import { GET as getGoal, DELETE as deleteGoal } from "@/app/api/goals/[id]/route";
import { GET as feedRoute } from "@/app/api/goals/[id]/feed/route";
import { POST as resetRoute } from "@/app/api/goals/[id]/reset/route";
import { POST as researchRoute } from "@/app/api/goals/[id]/research/route";
import { POST as interact } from "@/app/api/interactions/route";
import { POST as answer } from "@/app/api/quiz/[id]/answer/route";
import { GET as runRoute } from "@/app/api/runs/[id]/route";
import { GET as getResume, PUT as putResume } from "@/app/api/resume/route";
import { GET as matchRoute } from "@/app/api/resume/match/route";
import { GET as storageRoute } from "@/app/api/storage/route";
import { POST as cleanupRoute } from "@/app/api/storage/cleanup/route";
import { POST as wipeRoute } from "@/app/api/data/wipe/route";
import { GET as searchRoute } from "@/app/api/search/route";
import { GET as getDeep } from "@/app/api/items/[id]/deepdive/route";
import { RESUME } from "../unit/resume.test";

const TAG = "zauthtest";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (cookie: string, url = "http://localhost:3000/x", init: RequestInit = {}) =>
  new Request(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
const post = (cookie: string, body: unknown, method = "POST") =>
  req(cookie, "http://localhost:3000/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const signUpHttp = (body: Record<string, unknown>) => authPost(new Request("http://localhost:3000/api/auth/sign-up/email", {
  method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
  body: JSON.stringify({ name: "Someone", password: "correct horse battery", ...body }),
}));

/** Sign up via Better Auth's server API; returns the session cookie header + user id. */
async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({
    body: { name: email.split("@")[0], email, password: "correct horse battery" }, returnHeaders: true,
  });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let goalA = "";
let itemId = "";

beforeAll(async () => {
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  const res = await postGoal(post(A.cookie, { title: `${TAG} A's private goal`, level: "beginner", minutesPerDay: 20, formats: [], autoResearch: false }));
  expect(res.status).toBe(201);
  goalA = (await res.json()).id;
  [{ id: itemId }] = await q<{ id: string }>(
    `INSERT INTO content_items (type, canonical_url, title, summary, source) VALUES ('article', $1, $2, 'shared summary', 'fixture') RETURNING id`,
    [`https://example.com/${TAG}`, `${TAG} shared article`]);
  await q(`INSERT INTO goal_items (goal_id, item_id, relevance) VALUES ($1, $2, 0.9)`, [goalA, itemId]);
});
afterEach(() => {
  delete process.env.INVITE_CODE;
  delete process.env.OWNER_EMAIL;
});
afterAll(async () => {
  await stopBoss();
  await pool.end();
});

describe("auth basics", () => {
  it("no session → 401 {error, code: unauthenticated}; /api/me → {user: null}", async () => {
    const res = await listGoals(new Request("http://localhost:3000/api/goals"));
    expect([res.status, await res.json()]).toEqual([401, { error: "Please sign in.", code: "unauthenticated" }]);
    expect(await (await me(new Request("http://localhost:3000/api/me"))).json()).toEqual({ user: null });
  });
  it("/api/me → {id, email, name, role, verified}", async () => {
    expect(await (await me(req(A.cookie))).json()).toEqual({ user: { id: A.id, email: `a-${TAG}@example.com`, name: `a-${TAG}`, role: "user", verified: true } });
  });
  it("signup inserts our users row with the same id", async () => {
    expect(await q(`SELECT role FROM users WHERE id = $1`, [B.id])).toEqual([{ role: "user" }]);
  });
  it("POST /api/goals: minutesPerDay defaults to 20 and formats to every kind when omitted", async () => {
    const res = await postGoal(post(B.cookie, { title: `${TAG} defaults goal`, level: "beginner", autoResearch: false }));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    expect(await q(`SELECT minutes_per_day, formats FROM goals WHERE id = $1`, [id]))
      .toEqual([{ minutes_per_day: 20, formats: ["paper", "video", "article", "news", "resource", "practice"] }]);
    await q(`DELETE FROM goals WHERE id = $1`, [id]);
  });
});

describe("two-user isolation", () => {
  it("B can't see, read, change or delete A's goal", async () => {
    const mine = (await (await listGoals(req(A.cookie))).json()).goals.map((g: { id: string }) => g.id);
    const theirs = (await (await listGoals(req(B.cookie))).json()).goals.map((g: { id: string }) => g.id);
    expect(mine).toContain(goalA);
    expect(theirs).not.toContain(goalA);
    expect((await getGoal(req(A.cookie), ctx(goalA))).status).toBe(200);
    for (const res of [
      await getGoal(req(B.cookie), ctx(goalA)),
      await feedRoute(req(B.cookie), ctx(goalA)),
      await resetRoute(post(B.cookie, {}), ctx(goalA)),
      await researchRoute(post(B.cookie, {}), ctx(goalA)),
      await deleteGoal(req(B.cookie, undefined, { method: "DELETE" }), ctx(goalA)),
      await matchRoute(req(B.cookie, `http://localhost:3000/x?goalId=${goalA}`)),
      await searchRoute(req(B.cookie, `http://localhost:3000/x?q=shared&goalId=${goalA}`)),
    ]) expect(res.status).toBe(404);
    expect(await q(`SELECT 1 FROM goals WHERE id = $1`, [goalA])).toHaveLength(1);
  });

  it("B can't write interactions or quiz answers into A's goal", async () => {
    expect((await interact(post(B.cookie, { goalId: goalA, itemId, kind: "like" }))).status).toBe(404);
    const [{ id: quizId }] = await q<{ id: string }>(
      `INSERT INTO quiz_questions (item_id, question, choices, answer_index) VALUES ($1, 'Q?', '{a,b}', 0) RETURNING id`, [itemId]);
    expect((await answer(post(B.cookie, { goalId: goalA, choiceIndex: 0 }), ctx(quizId))).status).toBe(404);
    expect(await q(`SELECT 1 FROM interactions WHERE goal_id = $1`, [goalA])).toHaveLength(0);
    expect((await interact(post(A.cookie, { goalId: goalA, itemId, kind: "like" }))).status).toBe(201);
    expect((await answer(post(A.cookie, { goalId: goalA, choiceIndex: 0 }), ctx(quizId))).status).toBe(200);
  });

  it("runs: only the goal's owner can read them", async () => {
    const [{ id: runId }] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id, status) VALUES ($1, 'succeeded') RETURNING id`, [goalA]);
    expect((await runRoute(req(A.cookie), ctx(runId))).status).toBe(200);
    expect((await runRoute(req(B.cookie), ctx(runId))).status).toBe(404);
  });

  it("resumes are per user", async () => {
    expect((await putResume(post(A.cookie, RESUME, "PUT"))).status).toBe(200);
    expect((await (await getResume(req(A.cookie))).json()).resume).toMatchObject({ name: RESUME.name });
    expect(await (await getResume(req(B.cookie))).json()).toEqual({ resume: null, updatedAt: null });
  });

  it("storage counts are the caller's own; cleanup is owner-only", async () => {
    const a = await (await storageRoute(req(A.cookie))).json();
    const b = await (await storageRoute(req(B.cookie))).json();
    expect(a).toMatchObject({ goals: 1, items: 1 });
    expect(b).toMatchObject({ goals: 0, items: 0 });
    expect(b.dbBytes).toBeUndefined();
    const res = await cleanupRoute(post(B.cookie, {}));
    expect([res.status, (await res.json()).code]).toEqual([403, "owner_only"]);
  });

  it("shared corpus and articles stay readable to everyone signed in", async () => {
    const found = (await (await searchRoute(req(B.cookie, `http://localhost:3000/x?q=${TAG}`))).json()).items.map((i: { id: string }) => i.id);
    expect(found).toContain(itemId);
    expect((await getDeep(req(B.cookie), ctx(itemId))).status).toBe(200);
    expect((await getDeep(new Request("http://localhost:3000/x"), ctx(itemId))).status).toBe(401);
  });

  it("goal cap: MAX_GOALS_PER_USER → 429 goal_limit", async () => {
    process.env.MAX_GOALS_PER_USER = "1";
    try {
      const res = await postGoal(post(A.cookie, { title: `${TAG} one too many`, level: "beginner", minutesPerDay: 20, formats: [], autoResearch: false }));
      expect([res.status, (await res.json()).code]).toEqual([429, "goal_limit"]);
    } finally {
      delete process.env.MAX_GOALS_PER_USER;
    }
  });

  it("wipe deletes only the caller's data", async () => {
    await postGoal(post(B.cookie, { title: `${TAG} B's goal`, level: "beginner", minutesPerDay: 20, formats: [], autoResearch: false }));
    expect((await wipeRoute(post(B.cookie, { confirm: "DELETE MY DATA" }))).status).toBe(200);
    expect(await q(`SELECT 1 FROM goals WHERE user_id = $1`, [B.id])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM goals WHERE id = $1`, [goalA])).toHaveLength(1);
    expect(await q(`SELECT 1 FROM resumes WHERE user_id = $1`, [A.id])).toHaveLength(1);
    expect(await q(`SELECT 1 FROM content_items WHERE id = $1`, [itemId])).toHaveLength(1);
  });
});

describe("invite code", () => {
  const verifiedOf = async (email: string) =>
    (await q<{ verified: boolean }>(`SELECT u.verified FROM users u JOIN "user" a ON a.id = u.id WHERE a.email = $1`, [email]))[0]?.verified;
  it("INVITE_CODE set: no code → unverified account; wrong code → 403 invite_required; right code (any case) → verified", async () => {
    process.env.INVITE_CODE = "Purple Otter Jumps";
    const none = await signUpHttp({ email: `n-${TAG}@example.com` });
    expect(none.status).toBe(200);
    expect(await verifiedOf(`n-${TAG}@example.com`)).toBe(false);
    const wrong = await signUpHttp({ email: `w-${TAG}@example.com`, inviteCode: "nope" });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ code: "invite_required", error: expect.stringContaining("invite code") });
    expect(await q(`SELECT 1 FROM "user" WHERE email = $1`, [`w-${TAG}@example.com`])).toHaveLength(0);
    const ok = await signUpHttp({ email: `i-${TAG}@example.com`, inviteCode: " purple otter jumps " });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toMatch(/session_token/);
    expect(await verifiedOf(`i-${TAG}@example.com`)).toBe(true);
  });
  it("no INVITE_CODE: open signup, verified", async () => {
    expect((await signUpHttp({ email: `o-${TAG}@example.com` })).status).toBe(200);
    expect(await verifiedOf(`o-${TAG}@example.com`)).toBe(true);
  });
});

describe("owner", () => {
  it("first OWNER_EMAIL signup becomes owner and takes over the 'local' data (idempotent)", async () => {
    const [{ id: localGoal }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title) VALUES ($1, $2) RETURNING id`, [LOCAL_USER, `${TAG} old local goal`]);
    await q(`INSERT INTO interactions (user_id, goal_id, item_id, kind) VALUES ($1, $2, $3, 'view')`, [LOCAL_USER, localGoal, itemId]);
    await q(`INSERT INTO resumes (user_id, data) VALUES ($1, '{}') ON CONFLICT (user_id) DO NOTHING`, [LOCAL_USER]);
    process.env.OWNER_EMAIL = `Owner-${TAG}@Example.com`;
    const O = await signUp(`owner-${TAG}@example.com`);
    expect(await q(`SELECT role FROM users WHERE id = $1`, [O.id])).toEqual([{ role: "owner" }]);
    expect(await q(`SELECT user_id FROM goals WHERE id = $1`, [localGoal])).toEqual([{ user_id: O.id }]);
    expect(await q(`SELECT 1 FROM interactions WHERE user_id = $1`, [LOCAL_USER])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM resumes WHERE user_id = $1`, [O.id])).toHaveLength(1);
    expect((await (await listGoals(req(O.cookie))).json()).goals.map((g: { id: string }) => g.id)).toContain(localGoal);
    expect((await me(req(O.cookie)).then((r) => r.json())).user.role).toBe("owner");
    expect((await cleanupRoute(post(O.cookie, {}))).status).toBe(200);

    await onUserCreated({ id: O.id, email: `owner-${TAG}@example.com` }); // re-run: no-op
    expect(await q(`SELECT role FROM users WHERE role = 'owner'`)).toHaveLength(1);
    // the owner slot is taken: nobody else becomes owner
    const X = await signUp(`x-${TAG}@example.com`);
    process.env.OWNER_EMAIL = `x-${TAG}@example.com`;
    await onUserCreated({ id: X.id, email: `x-${TAG}@example.com` });
    expect(await q(`SELECT role FROM users WHERE id = $1`, [X.id])).toEqual([{ role: "user" }]);
  });
});
