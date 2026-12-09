import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { saveProfile } from "@/lib/profile";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { searchJob } from "@/lib/jobsearch/search";
import { INDIA_COMPANIES } from "@/lib/jobsearch/sources";
import { tailorJob } from "@/lib/tailor";
import { POST as searchesPost } from "@/app/api/job-searches/route";
import { POST as runPost } from "@/app/api/job-searches/[id]/run/route";
import { GET as resultsGet } from "@/app/api/job-searches/[id]/results/route";
import { GET as appsGet, POST as appsPost } from "@/app/api/applications/route";
import { PATCH as appPatch } from "@/app/api/applications/[id]/route";
import { GET as eventsGet } from "@/app/api/applications/[id]/events/route";
import { GET as tailorList, POST as tailorPost } from "@/app/api/resume/tailor/route";
import { POST as applyRoute } from "@/app/api/resume/tailor/[id]/apply/route";
import { POST as fromJob } from "@/app/api/goals/from-job/route";
import { RESUME } from "../unit/resume.test";
import type { JobApplication, JobMatch } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

// Every job source answers from inline fixtures; greenhouse "groww" is the one India board with jobs.
const gh = { jobs: [
  { id: 1, title: "Machine Learning Engineer", absolute_url: "https://boards.greenhouse.io/groww/jobs/1", location: { name: "Bengaluru, Karnataka, India" }, content: "Build models with Python, XGBoost and MLflow. 3+ years of experience." },
  { id: 2, title: "Senior React Full-stack Developer", absolute_url: "https://boards.greenhouse.io/groww/jobs/2", location: { name: "Bengaluru, Karnataka, India" }, content: "React. Some machine learning engineer exposure." },
] };
const him = { jobs: [
  { title: "Data Scientist", companyName: "IndiaCo", guid: "https://himalayas.app/companies/i/jobs/ds", locationRestrictions: ["India"], description: "Python, SQL, statistics." },
  { title: "Machine Learning Engineer", companyName: "USCo", guid: "https://himalayas.app/companies/u/jobs/mle", locationRestrictions: ["United States", "Canada"], description: "Python." },
] };
const urls: string[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  if (/boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com|himalayas\.app|jobicy\.com/.test(url)) {
    urls.push(url);
    if (url.includes("/boards/groww/")) return json(gh);
    if (url.includes("api.lever.co")) return json([]);
    if (url.includes("himalayas.app")) return json(him);
    return json({ jobs: [] });
  }
  if (/remotive\.com|remoteok\.com|arbeitnow\.com|hn\.algolia\.com/.test(url)) return json(url.includes("remoteok") ? [] : { jobs: [], data: [], hits: [] });
  return realFetch(input, init);
});

const ctx = <K extends string>(key: K, id: string) => ({ params: Promise.resolve({ [key]: id } as Record<K, string>) });
const get = (cookie: string, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie } });
const send = (cookie: string, body?: unknown, method = "POST") => new Request("http://localhost:3000/x", {
  method, headers: { cookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let A: { cookie: string; id: string };
const JD = "Machine Learning Engineer\nNorthwind - Bengaluru, India\nAbout Northwind: a fintech.\n- Build XGBoost and LightGBM models in Python\n" +
  "- Deploy with Docker, Kubernetes and MLflow\nRequirements: 3+ years of experience with Python and SQL.";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  await q(`DELETE FROM query_cache WHERE connector LIKE 'job:%'`);
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email: "a-zf1@example.com", password: "correct horse battery" }, returnHeaders: true });
  A = { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
  await saveResume(A.id, RESUME);
  await saveProfile(A.id, { roleFamily: "data", roleTitle: "Machine Learning Engineer", level: "mid", region: "india", yearsExperience: 4, targetCompanies: [] });
});
afterAll(async () => {
  await wipeUser(A.id);
  await q(`DELETE FROM "user" WHERE id = $1`, [A.id]);
  await stopBoss();
  await pool.end();
});

describe("India ML job search", () => {
  it("India-region search uses the curated boards + Himalayas/Jobicy; only relevant, India-eligible roles", async () => {
    const res = await searchesPost(send(A.cookie, { query: "Machine Learning Engineer", location: "Bengaluru" }));
    expect(res.status).toBe(201);
    const { search } = await res.json();
    expect(search.sources).toEqual(expect.arrayContaining(["himalayas", "jobicy"]));
    const { runId } = await (await runPost(send(A.cookie), ctx("id", search.id))).json();
    await searchJob.process(runId);
    const [run] = await q<{ status: string; counts: Record<string, number> }>(`SELECT status, counts FROM job_search_runs WHERE id = $1`, [runId]);
    expect(run.status).toBe("ready");
    for (const c of INDIA_COMPANIES) expect(urls.some((u) => u.includes(`/${c.slug}`)), c.slug).toBe(true);
    expect(urls.some((u) => /himalayas\.app\/jobs\/api\/search\?.*country=in/.test(u))).toBe(true);
    expect(urls.some((u) => /jobicy\.com\/api\/jobs\?count=100&geo=india/.test(u))).toBe(true);
    const matches: JobMatch[] = (await (await resultsGet(get(A.cookie), ctx("id", search.id))).json()).matches;
    const titles = matches.map((m) => `${m.listing.title} @ ${m.listing.company}`).sort();
    expect(titles).toEqual(["Data Scientist @ IndiaCo", "Machine Learning Engineer @ Groww"]);
  }, 90_000);
});

describe("tailor results survive a reload", () => {
  it("GET lists recent tailorings; ?latest=1 returns the newest in full; apply reports the saved copy's score", async () => {
    expect(await (await tailorList(get(A.cookie, "http://localhost:3000/x?latest=1"))).json()).toEqual({ job: null });
    const { id } = await (await tailorPost(send(A.cookie, { jobText: JD }))).json();
    await tailorJob.process(id);
    const { jobs } = await (await tailorList(get(A.cookie))).json();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id, status: "ready", title: "Machine Learning Engineer", goalId: null });
    expect(typeof jobs[0].scoreBefore).toBe("number");
    const { job } = await (await tailorList(get(A.cookie, "http://localhost:3000/x?latest=1"))).json();
    expect(job).toMatchObject({ id, status: "ready" });
    expect(job.result.gaps).toEqual(expect.arrayContaining(["xgboost", "kubernetes", "mlflow"]));
    expect(job.result.keywords.map((k: { term: string }) => k.term)).not.toContain("northwind");
    expect((await tailorList(get(A.cookie, "http://localhost:3000/x?goalId=nope"))).status).toBe(400);
    const saved = await applyRoute(send(A.cookie, { accept: [], summary: false, skills: true }), ctx("id", id));
    expect(saved.status).toBe(201);
    expect((await saved.json()).score).toBeGreaterThanOrEqual(job.result.scoreBefore);
  });
});

describe("goal level from the profile", () => {
  it("a job goal for a mid-level profile is intermediate even when the form sends beginner", async () => {
    const res = await fromJob(send(A.cookie, { jobText: JD, level: "beginner", autoResearch: false }));
    expect(res.status).toBe(201);
    const [g] = await q<{ level: string }>(`SELECT level FROM goals WHERE id = $1`, [(await res.json()).id]);
    expect(g.level).toBe("intermediate");
  });
});

describe("applications: interview date and status filters", () => {
  it("setting an interview date moves applied → interviewing (logged); ?status=active keeps applied items reachable", async () => {
    const mk = async (body: object) => ((await (await appsPost(send(A.cookie, body))).json()).application as JobApplication);
    const applied = await mk({ company: "Groww", role: "MLE", status: "applied" });
    const saved = await mk({ company: "Meesho", role: "DS" });
    const rejected = await mk({ company: "Old", role: "X", status: "rejected" });
    const at = new Date(Date.now() + 3 * 86400_000).toISOString();
    const r = await appPatch(send(A.cookie, { interviewAt: at }, "PATCH"), ctx("id", applied.id));
    expect((await r.json()).application).toMatchObject({ status: "interviewing" });
    const { events } = await (await eventsGet(get(A.cookie), ctx("id", applied.id))).json();
    expect(events.map((e: { kind: string; toStatus: string | null }) => [e.kind, e.toStatus])).toEqual(expect.arrayContaining([["status", "interviewing"], ["interview_scheduled", null]]));
    // An explicit status wins; an interview date on a rejected application leaves it rejected.
    expect((await (await appPatch(send(A.cookie, { interviewAt: at }, "PATCH"), ctx("id", rejected.id))).json()).application.status).toBe("rejected");
    expect((await mk({ company: "New", role: "Y", interviewAt: at })).status).toBe("interviewing");
    const list = async (qs: string) => ((await (await appsGet(get(A.cookie, `http://localhost:3000/x${qs}`))).json()).applications as JobApplication[]).map((a) => a.company).sort();
    expect(await list("?status=active")).toEqual(["Groww", "Meesho", "New"]);
    expect(await list("?status=saved")).toEqual([saved.company]);
    expect(await list("")).toHaveLength(4);
    expect((await appsGet(get(A.cookie, "http://localhost:3000/x?status=nope"))).status).toBe(400);
  });
});
