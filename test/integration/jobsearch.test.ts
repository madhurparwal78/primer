process.env.APPLY_PREP_DAILY_CAP = "2";
process.env.JOB_SEARCH_DAILY_CAP = "3";

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { dailyJobSearches, searchJob } from "@/lib/jobsearch/search";
import { prepJob } from "@/lib/jobsearch/prep";
import { GET as sourcesGet } from "@/app/api/job-sources/route";
import { GET as searchesGet, POST as searchesPost } from "@/app/api/job-searches/route";
import { PATCH as searchPatch, DELETE as searchDelete } from "@/app/api/job-searches/[id]/route";
import { POST as runPost } from "@/app/api/job-searches/[id]/run/route";
import { GET as resultsGet } from "@/app/api/job-searches/[id]/results/route";
import { PATCH as matchPatch } from "@/app/api/job-matches/[listingId]/route";
import { GET as prepGet, POST as prepPost } from "@/app/api/applications/[id]/prepare/route";
import { POST as markApplied } from "@/app/api/applications/[id]/mark-applied/route";
import { GET as appsGet } from "@/app/api/applications/route";
import { RESUME } from "../unit/resume.test";
import type { ApplyPrepResult, JobMatch, JobSearch } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

// Job sources answer from fixtures; every outgoing request is recorded (must all be GETs).
const fx = (f: string) => readFileSync(path.join(__dirname, "../fixtures/jobs", f), "utf8");
const FIXTURES: [RegExp, string][] = [
  [/api\.ashbyhq\.com\/posting-api\/job-board\/ramp/, "ashby.json"],
  [/remotive\.com\/api\/remote-jobs/, "remotive.json"],
  [/remoteok\.com\/api/, "remoteok.json"],
];
const calls: { url: string; method: string }[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const hit = FIXTURES.find(([re]) => re.test(url));
  if (!hit) return realFetch(input, init);
  calls.push({ url, method: init?.method ?? "GET" });
  return new Response(fx(hit[1]), { headers: { "content-type": "application/json" } });
});

const ctx = <K extends string>(key: K, id: string) => ({ params: Promise.resolve({ [key]: id } as Record<K, string>) });
const get = (cookie: string, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie } });
const send = (cookie: string, body?: unknown, method = "POST") => new Request("http://localhost:3000/x", {
  method, headers: { cookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let search: JobSearch;
let matches: JobMatch[] = [];
let applicationId = "";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  await q(`DELETE FROM query_cache WHERE connector LIKE 'job:%'`);
  A = await signUp("a-zjobs@example.com");
  B = await signUp("b-zjobs@example.com");
  await saveResume(A.id, { ...RESUME, skills: [...RESUME.skills, "Kotlin", "Android", "security"] });
});
afterAll(async () => {
  for (const u of [A, B]) {
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await stopBoss();
  await pool.end();
});

describe("job sources + searches", () => {
  it("lists sources (401 signed out); the scraper is disabled for a non-owner", async () => {
    expect((await sourcesGet(get(""))).status).toBe(401);
    const { sources } = await (await sourcesGet(get(B.cookie))).json();
    expect(sources.find((s: { id: string }) => s.id === "jobspy")).toMatchObject({ enabled: false, ownerOnly: true, kind: "scraper" });
  });

  it("validates searches; owner-only sources are refused for other users", async () => {
    expect((await searchesPost(send("", { query: "x y" }))).status).toBe(401);
    expect((await (await searchesPost(send(A.cookie, { query: "a" }))).json()).code).toBe("invalid_query");
    expect((await (await searchesPost(send(A.cookie, { query: "dev", sources: ["monster"] }))).json()).code).toBe("invalid_sources");
    expect((await searchesPost(send(B.cookie, { query: "dev", sources: ["jobspy"] }))).status).toBe(403);
    const res = await searchesPost(send(A.cookie, { query: "software engineer", remote: true, sources: ["ashby", "remotive", "remoteok"], companies: [{ ats: "ashby", slug: "Ramp" }] }));
    expect(res.status).toBe(201);
    search = (await res.json()).search;
    expect(search).toMatchObject({ query: "software engineer", remote: true, location: null, daily: false, lastRunAt: null, newCount: 0, companies: [{ ats: "ashby", slug: "ramp" }] });
  });

  it("runs: 202 {runId}, an active run is reused; the worker scores filtered, deduped listings", async () => {
    const r1 = await runPost(send(A.cookie), ctx("id", search.id));
    expect(r1.status).toBe(202);
    const { runId } = await r1.json();
    expect((await (await runPost(send(A.cookie), ctx("id", search.id))).json()).runId).toBe(runId);
    expect((await (await resultsGet(get(A.cookie), ctx("id", search.id))).json()).running).toBe(true);
    await searchJob.process(runId);
    const [run] = await q<{ status: string; counts: Record<string, number> }>(`SELECT status, counts FROM job_search_runs WHERE id = $1`, [runId]);
    expect(run.status).toBe("ready");
    expect(run.counts).toMatchObject({ ashby: 2, remotive: 3, remoteok: 3 });
    const body = await (await resultsGet(get(A.cookie), ctx("id", search.id))).json();
    expect(body.running).toBe(false);
    matches = body.matches;
    expect(matches.map((m) => m.listing.title).sort()).toEqual(["Software Engineer, Android", "Software Engineer, Security, Cloud"]);
    for (const m of matches) {
      expect(m.score).toBeGreaterThanOrEqual(0);
      expect(m.score).toBeLessThanOrEqual(100);
      expect(m.reasons.length).toBeGreaterThan(0);
      expect(m).toMatchObject({ status: "new", applicationId: null, listing: { source: "ashby", company: "Ramp", remote: true } });
    }
    expect(matches[0].score).toBeGreaterThanOrEqual(matches[1].score);
    const [s] = (await (await searchesGet(get(A.cookie))).json()).searches;
    expect(s.newCount).toBe(2);
    expect(s.lastRunAt).toBeTruthy();
  });

  it("a rerun finds nothing new; cached sources aren't refetched", async () => {
    const before = calls.length;
    const { runId } = await (await runPost(send(A.cookie), ctx("id", search.id))).json();
    await searchJob.process(runId);
    expect(calls.length).toBe(before);
    expect((await (await searchesGet(get(A.cookie))).json()).searches[0].newCount).toBe(0);
  });

  it("privacy: B can't see or touch A's searches, matches or prep", async () => {
    expect((await (await searchesGet(get(B.cookie))).json()).searches).toEqual([]);
    expect((await resultsGet(get(B.cookie), ctx("id", search.id))).status).toBe(404);
    expect((await searchPatch(send(B.cookie, { daily: true }, "PATCH"), ctx("id", search.id))).status).toBe(404);
    expect((await runPost(send(B.cookie), ctx("id", search.id))).status).toBe(404);
    expect((await searchDelete(send(B.cookie, undefined, "DELETE"), ctx("id", search.id))).status).toBe(404);
    expect((await matchPatch(send(B.cookie, { status: "saved" }, "PATCH"), ctx("listingId", matches[0].listing.id))).status).toBe(404);
  });
});

describe("save → tracker → prep → mark applied", () => {
  it("saving creates one tracker application with company/role/url", async () => {
    const res = await matchPatch(send(A.cookie, { status: "saved" }, "PATCH"), ctx("listingId", matches[0].listing.id));
    const body = await res.json();
    expect(body).toMatchObject({ status: "saved", applicationId: expect.any(String) });
    applicationId = body.applicationId;
    expect((await (await matchPatch(send(A.cookie, { status: "saved" }, "PATCH"), ctx("listingId", matches[0].listing.id))).json()).applicationId).toBe(applicationId);
    const { applications } = await (await appsGet(get(A.cookie))).json();
    expect(applications).toHaveLength(1);
    expect(applications[0]).toMatchObject({ id: applicationId, company: "Ramp", role: matches[0].listing.title, url: matches[0].listing.url, status: "saved", listingId: matches[0].listing.id, appliedAt: null });
  });

  it("dismissed matches are hidden unless asked for", async () => {
    await matchPatch(send(A.cookie, { status: "dismissed" }, "PATCH"), ctx("listingId", matches[1].listing.id));
    expect((await (await resultsGet(get(A.cookie), ctx("id", search.id))).json()).matches).toHaveLength(1);
    const d = await (await resultsGet(get(A.cookie, "http://localhost:3000/x?status=dismissed"), ctx("id", search.id))).json();
    expect(d.matches.map((m: JobMatch) => m.listing.id)).toEqual([matches[1].listing.id]);
  });

  it("prep: none → queued → ready with a grounded letter, 4-6 answers and a linked tailored resume", async () => {
    expect(await (await prepGet(get(A.cookie), ctx("id", applicationId))).json()).toEqual({ status: "none" });
    expect((await prepPost(send(B.cookie), ctx("id", applicationId))).status).toBe(404);
    const res = await prepPost(send(A.cookie), ctx("id", applicationId));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    expect((await (await prepPost(send(A.cookie), ctx("id", applicationId))).json()).id).toBe(id); // active one reused
    expect((await (await prepGet(get(A.cookie), ctx("id", applicationId))).json()).status).toBe("queued");
    await prepJob.process(id);
    const body = await (await prepGet(get(A.cookie), ctx("id", applicationId))).json();
    expect(body.status).toBe("ready");
    const r: ApplyPrepResult = body.result;
    expect(r.coverLetter).not.toMatch(/Google|300%/);
    expect(r.coverLetter).toMatch(/Python/);
    expect(r.answers.length).toBeGreaterThanOrEqual(4);
    expect(r.answers.length).toBeLessThanOrEqual(6);
    expect(JSON.stringify(r.answers)).not.toMatch(/Microsoft|12 years/);
    expect(r.applyUrl).toBe(matches[0].listing.url);
    expect(r.fitScore).toBeGreaterThanOrEqual(0);
    expect(r.resumeVersionId).toBeTruthy();
    const [app] = await q<{ resume_version_id: string }>(`SELECT resume_version_id FROM applications WHERE id = $1`, [applicationId]);
    expect(app.resume_version_id).toBe(r.resumeVersionId);
    expect((await prepGet(get(B.cookie), ctx("id", applicationId))).status).toBe(404);
  });

  it("prep is capped per user per day", async () => {
    const second = await prepPost(send(A.cookie), ctx("id", applicationId));
    expect(second.status).toBe(202);
    await prepJob.process((await second.json()).id);
    const third = await prepPost(send(A.cookie), ctx("id", applicationId));
    expect(third.status).toBe(429);
    expect((await third.json()).code).toBe("daily_limit");
  });

  it("mark-applied sets status + appliedAt and the match follows; B can't", async () => {
    expect((await markApplied(send(B.cookie), ctx("id", applicationId))).status).toBe(404);
    const { application } = await (await markApplied(send(A.cookie), ctx("id", applicationId))).json();
    expect(application).toMatchObject({ status: "applied", appliedAt: expect.any(String) });
    const [m] = await q<{ status: string }>(`SELECT status FROM job_matches WHERE user_id = $1 AND application_id = $2`, [A.id, applicationId]);
    expect(m.status).toBe("applied");
  });
});

describe("daily job + caps + no submission", () => {
  it("daily reruns daily searches and purges listings older than 45 days", async () => {
    await searchPatch(send(A.cookie, { daily: true }, "PATCH"), ctx("id", search.id));
    const [old] = await q<{ id: string }>(
      `INSERT INTO job_listings (source, external_id, title, company, url, dedupe_key, fetched_at) VALUES ('x', 'old', 't', 'c', 'https://x.test', 'k', now() - interval '50 days') RETURNING id`);
    await dailyJobSearches();
    expect(await q(`SELECT 1 FROM job_listings WHERE id = $1`, [old.id])).toHaveLength(0);
    const [run] = await q<{ id: string }>(`SELECT id FROM job_search_runs WHERE search_id = $1 AND status = 'queued'`, [search.id]);
    expect(run).toBeTruthy();
    await searchJob.process(run.id);
  });

  it("search runs are capped per user per day", async () => {
    const res = await runPost(send(A.cookie), ctx("id", search.id));
    expect(res.status).toBe(429);
  });

  it("every request the job code made was a GET", () => {
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});
