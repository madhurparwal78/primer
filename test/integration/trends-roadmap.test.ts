process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { saveProfile } from "@/lib/profile";
import { saveResume } from "@/lib/resume";
import { dailyTrends, roleKey, snapshotRole } from "@/lib/trends";
import { GET as trendsRoute } from "@/app/api/trends/route";
import { GET as roadmapRoute } from "@/app/api/roadmap/route";
import { RESUME } from "../unit/resume.test";

vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));

const TAG = "zbtrends";
const ROLE = { query: "Platform Engineer", region: "global" as const };
const json = async (r: Response | Promise<Response>) => { const res = await r; return { status: res.status, body: await res.json() }; };
// News and job sources: HN and GitHub answer with fixtures, everything else (job feeds, arXiv) is down.
const fetchMock = vi.fn(async (url: string | URL | Request) => {
  const u = String(url);
  if (u.startsWith("https://hn.algolia.com/api/v1/search?")) return Response.json({ hits: [{ objectID: "1", title: `HN ${new URL(u).searchParams.get("query")}`, url: `https://example.test/${TAG}/hn/${encodeURIComponent(u)}`, created_at: "2026-12-01T00:00:00Z" }] });
  if (u.startsWith("https://api.github.com/search/repositories")) return Response.json({ items: [{ full_name: "acme/tool", html_url: `https://example.test/${TAG}/gh`, description: "A tool", pushed_at: "2026-12-05T00:00:00Z" }] });
  return new Response("down", { status: 503 });
});

async function listing(i: number, daysAgo: number, skills: string, location = "Remote") {
  await q(`INSERT INTO job_listings (source, external_id, title, company, location, remote, url, description, posted_at, dedupe_key)
           VALUES ('test', $1, 'Platform Engineer', $2, $3, true, $4, $5, now() - make_interval(days => $6), $1)`,
  [`${TAG}-${daysAgo}-${i}`, `Co${i}`, location, `https://example.test/${TAG}/${daysAgo}/${i}`, `Requirements:\n- ${skills}`, daysAgo]);
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchMock);
  for (const t of ["career_profiles", "resumes"]) await q(`DELETE FROM ${t} WHERE user_id = $1`, [LOCAL_USER]);
  // current 30 days: 30 postings, kubernetes in 24 (80%); previous: 30 postings, kubernetes in 6 (20%), terraform in 30
  for (let i = 0; i < 30; i++) await listing(i, 3, i < 24 ? "Kubernetes and Python" : "Python");
  for (let i = 0; i < 30; i++) await listing(i, 40, i < 6 ? "Kubernetes and Terraform" : "Terraform");
  await listing(99, 3, "Kubernetes", "Berlin, Germany"); // on-site outside India: global only
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await q(`DELETE FROM job_listings WHERE external_id LIKE $1`, [`${TAG}-%`]);
  await q(`DELETE FROM role_skill_snapshots WHERE role_key LIKE 'platform engineer|%'`);
  for (const t of ["career_profiles", "resumes", "goals"]) await q(`DELETE FROM ${t} WHERE user_id = $1`, [LOCAL_USER]);
  await pool.end();
});

describe("GET /api/trends", () => {
  it("404 without a profile; 400 on bad params", async () => {
    expect((await json(trendsRoute(new Request("http://t/api/trends")))).body.code).toBe("no_profile");
    expect((await json(trendsRoute(new Request("http://t/api/trends?region=mars")))).status).toBe(400);
    expect((await json(trendsRoute(new Request("http://t/api/trends?roleFamily=other&region=global")))).body.code).toBe("no_title");
  });

  it("shares from cached listings, region-filtered; no 30-day snapshot = no change, no fetch on the request path", async () => {
    fetchMock.mockClear();
    const { status, body } = await json(trendsRoute(new Request("http://t/api/trends?roleFamily=software&title=Platform%20Engineer&region=global")));
    expect(status).toBe(200);
    expect(body.sampleSize).toBe(31);
    const k8s = body.skills.find((s: { skill: string }) => s.skill === "kubernetes");
    expect(k8s).toMatchObject({ postings: 25, share: 80.6, change: null });
    expect(body.rising).toEqual([]);
    expect(body.notes.join(" ")).toMatch(/31 matching postings.*No snapshot from 30 days ago/);
    expect(body.news).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    const india = await json(trendsRoute(new Request("http://t/api/trends?roleFamily=software&title=Platform%20Engineer&region=india")));
    expect(india.body.sampleSize).toBe(30); // bare "Remote" with no restriction is open to India; Berlin on-site is not
  });

  it("change vs the 30-day-old snapshot; rising/declining need 5+ postings in both windows and Bonferroni-corrected significance", async () => {
    await q(`INSERT INTO role_skill_snapshots (role_key, day, sample_size, skills) VALUES ($1, current_date - 30, 30, '{"kubernetes": 6, "python": 30, "terraform": 4}')`, [roleKey(ROLE)]);
    const { body } = await json(trendsRoute(new Request("http://t/api/trends?roleFamily=software&title=Platform%20Engineer&region=global")));
    expect(body.skills.find((s: { skill: string }) => s.skill === "kubernetes").change).toBeCloseTo(60.6, 1);
    expect(body.rising).toEqual(["kubernetes"]);
    expect(body.declining).toEqual([]); // python barely moved; terraform had 4 (< 5) postings
    expect(body.notes.join(" ")).toMatch(/30 postings of 30 days ago/);
  });

  it("snapshotRole and the daily job store today's window for active profiles", async () => {
    expect((await snapshotRole(ROLE)).sampleSize).toBe(31);
    await saveProfile(LOCAL_USER, { roleFamily: "software", roleTitle: "Platform Engineer", level: "mid", region: "global", yearsExperience: 3, targetCompanies: [] });
    await q(`DELETE FROM role_skill_snapshots WHERE role_key = $1 AND day = current_date`, [roleKey(ROLE)]);
    await dailyTrends(); // job sources are down: it still snapshots what the cache has
    const [row] = await q<{ sample_size: number }>(`SELECT sample_size FROM role_skill_snapshots WHERE role_key = $1 AND day = current_date`, [roleKey(ROLE)]);
    expect(row.sample_size).toBe(31);
    // the daily job fetched and cached relevant news; requests now read it (and today's snapshot)
    fetchMock.mockClear();
    const { body } = await json(trendsRoute(new Request("http://t/api/trends?roleFamily=software&title=Platform%20Engineer&region=global")));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.news.map((n: { source: string }) => n.source)).toContain("hn");
    expect(body.news.every((n: { title: string; source: string }) => n.source === "github" || /platform|kubernetes|python/i.test(n.title))).toBe(true);
  });
});

describe("PUT /api/profile", () => {
  it("is a partial update: omitted targetDate/weeklyHours keep their stored value, null clears", async () => {
    const base = { roleFamily: "software" as const, roleTitle: "Platform Engineer", level: "mid" as const, region: "global" as const, yearsExperience: 3, targetCompanies: [] };
    await saveProfile(LOCAL_USER, { ...base, targetDate: "2027-03-15", weeklyHours: 12 });
    expect(await saveProfile(LOCAL_USER, { ...base, roleTitle: "SRE" })).toMatchObject({ roleTitle: "SRE", targetDate: "2027-03-15", weeklyHours: 12 });
    expect(await saveProfile(LOCAL_USER, { ...base, targetDate: null })).toMatchObject({ targetDate: null, weeklyHours: 12 });
  });
});

describe("GET /api/roadmap", () => {
  it("plan from the profile, gaps vs trends, weeklyHours/targetDate; 404 for someone else's goal", async () => {
    await saveResume(LOCAL_USER, { ...RESUME, skills: ["Python"] });
    await saveProfile(LOCAL_USER, { roleFamily: "software", roleTitle: "Platform Engineer", level: "mid", region: "global", yearsExperience: 3, targetCompanies: [], weeklyHours: 10 });
    const { status, body } = await json(roadmapRoute(new Request("http://t/api/roadmap")));
    expect(status).toBe(200);
    const learned = body.weeks.flatMap((w: { learn: string[] }) => w.learn);
    expect(learned).toContain("kubernetes"); // in 80% of postings, not on the resume
    expect(learned).not.toContain("python"); // on the resume
    expect(body.assumptions.join(" ")).toMatch(/10 hours a week/);
    expect(body.assumptions.join(" ")).toMatch(/No goal selected/);
    const fixed = await json(roadmapRoute(new Request("http://t/api/roadmap?weeks=6")));
    expect(fixed.body.weeks).toHaveLength(6);
    expect((await json(roadmapRoute(new Request("http://t/api/roadmap?weeks=99")))).status).toBe(400);
    expect((await json(roadmapRoute(new Request("http://t/api/roadmap?goalId=00000000-0000-0000-0000-000000000000")))).status).toBe(404);
  });
});
