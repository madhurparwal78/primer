import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { platformImportJob, rewriteJob } from "@/lib/platform-profiles";
import { GET as getProfile, PUT as putProfile } from "@/app/api/platform-profiles/[platform]/route";
import { POST as importPost } from "@/app/api/platform-profiles/[platform]/import/route";
import { GET as importGet } from "@/app/api/platform-profiles/[platform]/import/[id]/route";
import { GET as checksGet } from "@/app/api/platform-profiles/[platform]/checks/route";
import { GET as rewriteGet, POST as rewritePost } from "@/app/api/platform-profiles/[platform]/rewrite/route";
import { PUT as putResume } from "@/app/api/resume/route";
import { GET as platformsGet } from "@/app/api/platforms/route";
import { GET as platformGet } from "@/app/api/platforms/[id]/route";
import { PUT as putCareer } from "@/app/api/profile/route";
import { PLATFORM_IDS } from "@/lib/platforms";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

type U = { cookie: string; id: string };
async function signUp(email: string): Promise<U> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}
const ctx = (platform: string, id = "") => ({ params: Promise.resolve({ platform, id }) });
const json = (u: U, method: string, body: unknown) =>
  new Request("http://x", { method, headers: { cookie: u.cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
const get = (u: U, url = "http://x") => new Request(url, { headers: { cookie: u.cookie } });
const upload = (u: U, platform: string, text: string, name = "profile.txt") => {
  const form = new FormData();
  form.append("file", new File([text], name));
  return importPost(new Request("http://x", { method: "POST", headers: { cookie: u.cookie }, body: form }), ctx(platform));
};
const exportText = readFileSync(new URL("../fixtures/linkedin-export.txt", import.meta.url), "utf8");
const RESUME = {
  name: "Asha Rao", headline: "Senior Backend Engineer", email: "asha@example.com", phone: "", location: "Bengaluru", links: [],
  summary: "Backend engineer for payments and logistics.",
  experience: [{ company: "Parcelly", title: "Senior Backend Engineer", location: "", start: "Apr 2023", end: "Present",
    bullets: ["Led the move of order events to Kafka, cutting checkout p99 latency from 900 ms to 250 ms"] }],
  education: [], skills: ["Go", "Kafka", "PostgreSQL", "Redis"], projects: [],
};
const PROFILE = { headline: "Senior Backend Engineer | Go", about: "", experience: [{ title: "Senior Backend Engineer", company: "Parcelly", dates: "April 2023 - Present", description: "Led the move of order events to Kafka." }],
  skills: ["Go"], location: "Bengaluru, India", openToWork: null, extras: {} };

let A: U, B: U;
beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp("a-platform@example.com");
  B = await signUp("b-platform@example.com");
});
afterAll(async () => {
  for (const u of [A, B]) { await wipeUser(u.id); await q(`DELETE FROM "user" WHERE id = $1`, [u.id]); }
  await stopBoss();
  await pool.end();
});

describe("platform profiles", () => {
  it("auth, unknown platform 404, PUT/GET round trip, private per user", async () => {
    expect((await getProfile(new Request("http://x"), ctx("linkedin"))).status).toBe(401);
    expect((await getProfile(get(A), ctx("myspace"))).status).toBe(404);
    expect(await (await getProfile(get(A), ctx("linkedin"))).json()).toEqual({ profile: null });
    expect((await putProfile(json(A, "PUT", { ...PROFILE, skills: "Go" }), ctx("linkedin"))).status).toBe(400);
    const put = await putProfile(json(A, "PUT", PROFILE), ctx("linkedin"));
    expect(put.status).toBe(200);
    const { profile } = await (await getProfile(get(A), ctx("linkedin"))).json();
    expect(profile).toMatchObject({ ...PROFILE, platform: "linkedin" });
    expect(profile.updatedAt).toBeTruthy();
    expect(await (await getProfile(get(B), ctx("linkedin"))).json()).toEqual({ profile: null });
    expect(await (await getProfile(get(A), ctx("naukri"))).json()).toEqual({ profile: null });
  });

  it("LinkedIn export import: parsed without the model (ready at once), private", async () => {
    const res = await upload(A, "linkedin", exportText);
    expect(res.status).toBe(202);
    const { id } = await res.json();
    const body = await (await importGet(get(A), ctx("linkedin", id))).json();
    expect(body.status).toBe("ready");
    expect(body.draft.experience).toHaveLength(3);
    expect(body.draft.headline).toMatch(/^Senior Backend Engineer at Parcelly/);
    expect((await importGet(get(B), ctx("linkedin", id))).status).toBe(404);
    expect((await importGet(get(A), ctx("naukri", id))).status).toBe(404);
  });

  it("pasted text with leftovers: worker structures them, fabrications dropped, text cleared", async () => {
    const text = "Backend Engineer with Go and Kafka experience\nPune, Maharashtra\nThings I use daily:\n- Go\n- Kafka\nNotice Period: 15 Days";
    const { id } = await (await upload(A, "naukri", text)).json();
    await expect((await importGet(get(A), ctx("naukri", id))).json()).resolves.toMatchObject({ status: "queued" });
    await platformImportJob.process(id);
    const body = await (await importGet(get(A), ctx("naukri", id))).json();
    expect(body.status).toBe("ready");
    expect(body.draft).toMatchObject({ headline: "Backend Engineer with Go and Kafka experience", location: "Pune, Maharashtra", extras: { noticePeriod: "15 Days" } });
    expect(body.draft.skills).toEqual(["Go", "Kafka"]);
    expect(JSON.stringify(body.draft)).not.toMatch(/Initech|Kubernetes/);
    expect(body.warnings.join(" ")).toMatch(/left out/);
    expect((await q<{ text: string | null }>(`SELECT text FROM platform_profile_imports WHERE id = $1`, [id]))[0].text).toBeNull();
  });

  it("checks: deterministic, cites rules, 404 for another user's goal", async () => {
    await putResume(json(A, "PUT", RESUME));
    const c = await (await checksGet(get(A, "http://x/checks"), ctx("linkedin"))).json();
    expect(c.items.length).toBeGreaterThan(5);
    expect(c.searchKeywords.find((k: { term: string }) => k.term === "redis")).toMatchObject({ inProfile: false });
    expect(c.consistency).toEqual([]);
    const [{ id: goalB }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, context) VALUES ($1, 'Job', 'Backend Engineer Go') RETURNING id`, [B.id]);
    expect((await checksGet(get(A, `http://x/checks?goalId=${goalB}`), ctx("linkedin"))).status).toBe(404);
    const empty = await (await checksGet(get(B, "http://x/checks"), ctx("naukri"))).json();
    expect(empty.items.find((i: { id: string }) => i.id === "headline").status).toBe("fail");
  });

  it("rewrite: needs resume + profile, worker result grounded and within limits, private", async () => {
    expect((await rewritePost(json(B, "POST", {}), ctx("linkedin"))).status).toBe(404); // no resume
    const res = await rewritePost(json(A, "POST", {}), ctx("linkedin"));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    await expect((await rewritePost(json(A, "POST", {}), ctx("linkedin"))).json()).resolves.toEqual({ id }); // active one reused
    await rewriteJob.process(id);
    const body = await (await rewriteGet(get(A, `http://x?id=${id}`), ctx("linkedin"))).json();
    expect(body.status).toBe("ready");
    const r = body.result;
    expect(r.headlines).toHaveLength(3);
    for (const h of r.headlines) expect(h.length).toBeLessThanOrEqual(220);
    expect(JSON.stringify(r)).not.toMatch(/Google|Netflix|300%|Kubernetes/);
    expect(r.about).toMatch(/900 ms to 250 ms/);
    expect(r.skills.add).toEqual(expect.arrayContaining(["Kafka", "PostgreSQL", "Redis"]));
    expect(await (await rewriteGet(get(B), ctx("linkedin"))).json()).toEqual({ status: null });
    expect((await rewriteGet(get(B, `http://x?id=${id}`), ctx("linkedin"))).status).toBe(404);
    expect((await q(`SELECT 1 FROM platform_profile_rewrites WHERE id = $1 AND input = '{}'::jsonb`, [id])).length).toBe(1); // snapshot dropped
  });

  it("daily cap: PROFILE_REWRITE_DAILY_CAP per user", async () => {
    process.env.PROFILE_REWRITE_DAILY_CAP = "2";
    try {
      await putProfile(json(A, "PUT", PROFILE), ctx("naukri"));
      const first = await (await rewritePost(json(A, "POST", {}), ctx("naukri"))).json();
      await rewriteJob.process(first.id);
      const over = await rewritePost(json(A, "POST", {}), ctx("naukri"));
      expect([over.status, (await over.json()).code]).toEqual([429, "daily_limit"]);
      const n = await (await rewriteGet(get(A), ctx("naukri"))).json();
      for (const h of n.result.headlines) expect(h.length).toBeGreaterThanOrEqual(50);
      for (const h of n.result.headlines) expect(h.length).toBeLessThanOrEqual(250);
      expect(JSON.stringify(n.result)).not.toMatch(/Kubernetes|Communication/);
    } finally {
      delete process.env.PROFILE_REWRITE_DAILY_CAP;
    }
  });

  it("any registry platform: round trip, checks, rewrite; text-only platforms refuse PDFs", async () => {
    const gh = { ...PROFILE, headline: "Senior Backend Engineer | Go", experience: [], extras: { pinned: "parcel-api, kafka-tools" } };
    expect((await putProfile(json(A, "PUT", gh), ctx("github"))).status).toBe(200);
    expect((await (await getProfile(get(A), ctx("github"))).json()).profile).toMatchObject({ platform: "github", extras: { pinned: "parcel-api, kafka-tools" } });
    const c = await (await checksGet(get(A, "http://x/checks"), ctx("github"))).json();
    expect(c.items.map((i: { why: string }) => i.why.slice(0, 3))).toEqual(expect.arrayContaining(["GH-"]));
    expect(c.items.find((i: { id: string }) => i.id === "pinned").status).toBe("pass");
    const { id } = await (await rewritePost(json(A, "POST", {}), ctx("github"))).json();
    await rewriteJob.process(id);
    const r = (await (await rewriteGet(get(A, `http://x?id=${id}`), ctx("github"))).json()).result;
    for (const h of r.headlines) expect(h.length).toBeLessThanOrEqual(160);
    expect((await upload(A, "github", "%PDF-1.4 fake", "profile.pdf")).status).toBe(415);
    for (const bad of ["myspace", "constructor", "__proto__"]) expect((await checksGet(get(A, "http://x/checks"), ctx(bad))).status).toBe(404);
  });

  it("GET /api/platforms: every platform, ranked for the career profile, query overrides", async () => {
    expect((await platformsGet(new Request("http://x"), ctx(""))).status).toBe(401);
    const all = await (await platformsGet(get(B), ctx(""))).json();
    expect(all.platforms.map((p: { id: string }) => p.id).sort()).toEqual([...PLATFORM_IDS].sort());
    expect(Object.keys(all.platforms[0]).sort()).toEqual(["category", "id", "name", "relevance", "url", "whyItMatters"]);
    await putCareer(json(B, "PUT", { roleFamily: "design", roleTitle: "Product Designer", level: "mid", region: "global", yearsExperience: 3, targetCompanies: [] }));
    const mine = (await (await platformsGet(get(B), ctx(""))).json()).platforms as { id: string; relevance: string }[];
    const rel = (ps: typeof mine, id: string) => ps.find((p) => p.id === id)!.relevance;
    expect([rel(mine, "dribbble"), rel(mine, "naukri"), rel(mine, "kaggle")]).toEqual(["core", "optional", "optional"]);
    const india = (await (await platformsGet(get(B, "http://x?roleFamily=software&region=india"), ctx(""))).json()).platforms;
    expect([rel(india, "naukri"), rel(india, "github"), rel(india, "dribbble")]).toEqual(["core", "core", "optional"]);
    expect((await platformsGet(get(B, "http://x?roleFamily=astronaut"), ctx(""))).status).toBe(400);
  });

  it("GET /api/platforms/[id]: the entry for rendering, 404 for unknown and prototype keys", async () => {
    const one = (id: string, u?: U) => platformGet(u ? get(u) : new Request("http://x"), { params: Promise.resolve({ id }) });
    expect((await one("github")).status).toBe(401);
    for (const bad of ["myspace", "constructor", "__proto__", "toString"]) expect((await one(bad, A)).status).toBe(404);
    for (const id of PLATFORM_IDS) {
      const { platform: p } = await (await one(id, A)).json();
      expect(p).toMatchObject({ id, name: expect.any(String), url: expect.stringMatching(/^https:\/\//), whyItMatters: expect.any(String), importFormats: expect.arrayContaining(["text"]) });
      expect(p.fields.find((f: { key: string }) => f.key === "headline")).toMatchObject({ label: expect.any(String), maxLen: expect.any(Number) });
      expect(new Set(p.rules.map((r: { id: string }) => r.id)).size).toBe(p.rules.length);
      for (const r of p.rules) {
        expect(Object.keys(r).sort()).toEqual(["id", "label", "level", "source", "why"]);
        expect(r.why).not.toMatch(/\{\w+\}/);
      }
    }
    expect((await (await one("linkedin", A)).json()).platform.importFormats).toEqual(["linkedin-pdf", "text"]);
  });
});
