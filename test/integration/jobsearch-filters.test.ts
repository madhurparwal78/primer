import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { GET as searchesGet, POST as searchesPost } from "@/app/api/job-searches/route";
import { GET as resultsGet } from "@/app/api/job-searches/[id]/results/route";
import { POST as runPost } from "@/app/api/job-searches/[id]/run/route";
import { PATCH as searchPatch } from "@/app/api/job-searches/[id]/route";
import type { ResultsResponse } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string, qs = "") => new Request(`http://localhost:3000/x${qs}`, { headers: { cookie } });
const post = (cookie: string, body: unknown) => new Request("http://localhost:3000/x", {
  method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let searchId = "";
let facetSearch = "";
let bulkSearch = "";

const signUp = async (email: string) => {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
};
const addListing = async (user: string, search: string, l: { ext: string; title: string; location?: string | null; remote?: boolean | null; salary?: string | null; description?: string; score: number }) => {
  const [row] = await q<{ id: string }>(
    `INSERT INTO job_listings (source, external_id, title, company, location, remote, salary, url, description, posted_at, dedupe_key)
     VALUES ('test', $1, $2, 'Acme', $3, $4, $5, 'https://example.com/' || $1, $6, now(), $1) RETURNING id`,
    [`jsf-${l.ext}`, l.title, l.location ?? null, l.remote ?? null, l.salary ?? null, l.description ?? ""]);
  await q(`INSERT INTO job_matches (user_id, listing_id, score) VALUES ($1, $2, $3)`, [user, row.id, l.score]);
  await q(`INSERT INTO job_search_hits (search_id, listing_id) VALUES ($1, $2)`, [search, row.id]);
};

const FIXTURES = [
  // Its years are past the 600-character preview: facets must come from the full description.
  { ext: "f-us", title: "Senior Backend Engineer", location: "Remote, US", remote: true, salary: "$150k–$200k", description: `${"x".repeat(700)} 5+ years of experience`, score: 90 },
  { ext: "f-gh", title: "Backend Engineer", location: "New York, NY", remote: false, description: "US Pay Range $120,000 &mdash; $160,000 USD. 3+ years of experience.", score: 80 },
  { ext: "f-in", title: "Junior Developer", location: "Bengaluru (Hybrid)", salary: "₹12–22 LPA", description: "1+ years of experience", score: 70 },
  { ext: "f-none", title: "Engineering Manager", location: "Berlin", description: "Grow a team.", score: 60 },
  { ext: "f-eur", title: "Software Engineer II", location: "Remote", remote: true, salary: "€90K – €120K", score: 50 },
  { ext: "f-blank", title: "Platform Engineer", score: 40 },
];

// Four listings: posted 2 days ago (score 50), 10 days ago (score 90), 40 days ago (score 70) and undated (score 80).
beforeAll(async () => {
  A = await signUp("a-jsfilters@example.com");
  const r = await searchesPost(post(A.cookie, { query: "Frontend Engineer" }));
  searchId = (await r.json()).search.id;
  for (const [ext, days, score] of [["d2", 2, 50], ["d10", 10, 90], ["d40", 40, 70], ["none", null, 80]] as const) {
    const [l] = await q<{ id: string }>(
      `INSERT INTO job_listings (source, external_id, title, company, url, posted_at, dedupe_key)
       VALUES ('test', $1, $1, 'Acme', 'https://example.com/' || $1, CASE WHEN $2::int IS NULL THEN NULL ELSE now() - make_interval(days => $2::int) END, $1)
       RETURNING id`, [`jsf-${ext}`, days]);
    await q(`INSERT INTO job_matches (user_id, listing_id, score) VALUES ($1, $2, $3)`, [A.id, l.id, score]);
    await q(`INSERT INTO job_search_hits (search_id, listing_id) VALUES ($1, $2)`, [searchId, l.id]);
  }
  // B: six listings with known facets, and a bulk search of 320 matches.
  B = await signUp("b-jsfilters@example.com");
  facetSearch = (await (await searchesPost(post(B.cookie, { query: "Facet Engineer" }))).json()).search.id;
  bulkSearch = (await (await searchesPost(post(B.cookie, { query: "Bulk Engineer" }))).json()).search.id;
  for (const l of FIXTURES) await addListing(B.id, facetSearch, l);
  await q(`WITH l AS (
      INSERT INTO job_listings (source, external_id, title, company, remote, url, dedupe_key)
      SELECT 'test', 'jsf-bulk-' || i, 'Bulk ' || i, 'Acme', i > 10, 'https://example.com/bulk/' || i, 'jsf-bulk-' || i FROM generate_series(1, 320) i
      RETURNING id, remote),
    m AS (INSERT INTO job_matches (user_id, listing_id, score) SELECT $1, id, CASE WHEN remote THEN 50 ELSE 100 END FROM l)
    INSERT INTO job_search_hits (search_id, listing_id) SELECT $2, id FROM l`, [B.id, bulkSearch]);
});
afterAll(async () => {
  await q(`DELETE FROM job_listings WHERE external_id LIKE 'jsf-%'`);
  for (const u of [A, B]) {
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await stopBoss();
  await pool.end();
});

const results = async (qs: string) => {
  const body = await (await resultsGet(get(A.cookie, qs), ctx(searchId))).json();
  return { titles: body.matches.map((m: { listing: { title: string } }) => m.listing.title), undated: body.undated };
};

describe("job search results filters", () => {
  it("defaults to best match first, undated 0", async () => {
    expect(await results("")).toEqual({ titles: ["jsf-d10", "jsf-none", "jsf-d40", "jsf-d2"], undated: 0 });
  });
  it("postedWithin keeps recent dated listings and counts the undated ones it hid", async () => {
    expect(await results("?postedWithin=7")).toEqual({ titles: ["jsf-d2"], undated: 1 });
    expect(await results("?postedWithin=30")).toEqual({ titles: ["jsf-d10", "jsf-d2"], undated: 1 });
    expect(await results("?postedWithin=30&status=saved")).toEqual({ titles: [], undated: 0 });
  });
  it("an unknown postedWithin is ignored", async () => {
    expect((await results("?postedWithin=5")).undated).toBe(0);
  });
  it("sort=newest orders by posting date, undated last", async () => {
    expect((await results("?sort=newest")).titles).toEqual(["jsf-d2", "jsf-d10", "jsf-d40", "jsf-none"]);
    expect((await results("?sort=newest&postedWithin=30")).titles).toEqual(["jsf-d2", "jsf-d10"]);
  });
});

type Body = ResultsResponse;
const facetResults = async (qs = "", search = facetSearch): Promise<Body & { titles: string[] }> => {
  const body: Body = await (await resultsGet(get(B.cookie, qs), ctx(search))).json();
  return { ...body, titles: body.matches.map((m) => m.listing.title) };
};
const none = { salary: 0, otherCurrency: 0, workMode: 0, seniority: 0, years: 0 };

describe("job search results facets", () => {
  it("no filters: every facet counted, the most common salary currency is the default", async () => {
    const r = await facetResults();
    expect(r).toMatchObject({ total: 6, shown: 6, currency: "USD", hidden: none, running: false, undated: 0 });
    expect(r.titles).toEqual(FIXTURES.map((f) => f.title));
    expect(r.facets).toEqual({
      workMode: { remote: 2, hybrid: 1, onsite: 1, unknown: 2 },
      seniority: { entry: 1, mid: 2, senior: 1, lead: 1, unknown: 1 },
      years: { "0-2": 1, "3-5": 2, "6+": 0, unknown: 3 },
      currency: { USD: 2, INR: 1, EUR: 1 },
      salaryRange: { USD: [120_000, 200_000], INR: [1_200_000, 2_200_000], EUR: [90_000, 120_000] },
    });
  });
  it("each match carries its facets, and only a 600-character description preview", async () => {
    const [us, gh] = (await facetResults()).matches;
    expect(us.facets).toEqual({ salary: { min: 150_000, max: 200_000, currency: "USD" }, workMode: "remote", seniority: "senior", yearsAsked: 5, jobType: null });
    expect(us.listing.description).toHaveLength(600);
    expect(gh.facets).toMatchObject({ salary: { min: 120_000, max: 160_000, currency: "USD" }, workMode: "onsite", seniority: "mid", yearsAsked: 3 });
  });
  it("salary keeps overlapping ranges in the chosen currency; the rest are counted as hidden", async () => {
    const r = await facetResults("?salaryMin=130000");
    expect(r).toMatchObject({ titles: ["Senior Backend Engineer", "Backend Engineer"], total: 6, shown: 2, hidden: { ...none, salary: 2, otherCurrency: 2 } });
    expect(r.facets.currency).toEqual({ USD: 2, INR: 1, EUR: 1 }); // its own filter excluded
    expect((await facetResults("?salaryMin=170000&salaryMax=180000")).titles).toEqual(["Senior Backend Engineer"]);
    expect((await facetResults("?salaryMax=125000")).titles).toEqual(["Backend Engineer"]);
  });
  it("unknown=salary also keeps the jobs with no salary, never other currencies", async () => {
    const r = await facetResults("?salaryMin=130000&unknown=salary");
    expect(r.titles).toEqual(["Senior Backend Engineer", "Backend Engineer", "Engineering Manager", "Platform Engineer"]);
    expect(r.hidden).toEqual({ ...none, otherCurrency: 2 });
  });
  it("currency switches the salary filter and the default", async () => {
    const r = await facetResults("?currency=inr&salaryMin=1500000");
    expect(r).toMatchObject({ currency: "INR", titles: ["Junior Developer"], shown: 1, hidden: { ...none, salary: 2, otherCurrency: 3 } });
  });
  it("workMode and seniority: lists, hidden counts and facet counts against the other filters", async () => {
    const wm = await facetResults("?workMode=remote,hybrid");
    expect(wm).toMatchObject({ titles: ["Senior Backend Engineer", "Junior Developer", "Software Engineer II"], hidden: { ...none, workMode: 2 } });
    expect(wm.facets.workMode).toEqual({ remote: 2, hybrid: 1, onsite: 1, unknown: 2 });
    expect(wm.facets.seniority).toEqual({ entry: 1, mid: 1, senior: 1, lead: 0, unknown: 0 });
    const both = await facetResults("?seniority=mid&workMode=remote");
    expect(both).toMatchObject({ titles: ["Software Engineer II"], shown: 1, hidden: none });
    expect(both.facets.workMode).toEqual({ remote: 1, hybrid: 0, onsite: 1, unknown: 0 });
    expect(both.facets.seniority).toEqual({ entry: 0, mid: 1, senior: 1, lead: 0, unknown: 0 });
    expect((await facetResults("?seniority=lead,entry")).titles).toEqual(["Junior Developer", "Engineering Manager"]);
    expect((await facetResults("?seniority=lead&unknown=seniority")).titles).toEqual(["Engineering Manager", "Platform Engineer"]);
  });
  it("yearsMax keeps jobs asking at most that many years", async () => {
    expect(await facetResults("?yearsMax=2")).toMatchObject({ titles: ["Junior Developer"], hidden: { ...none, years: 3 } });
    expect((await facetResults("?yearsMax=5")).shown).toBe(3);
    const r = await facetResults("?yearsMax=2&unknown=years,workMode");
    expect(r.titles).toEqual(["Junior Developer", "Engineering Manager", "Software Engineer II", "Platform Engineer"]);
    expect(r.facets.years).toEqual({ "0-2": 1, "3-5": 2, "6+": 0, unknown: 3 });
  });
  it("q searches title, company and location, every word", async () => {
    expect((await facetResults("?q=bengaluru")).titles).toEqual(["Junior Developer"]);
    expect((await facetResults("?q=backend%20new%20york")).titles).toEqual(["Backend Engineer"]);
    expect((await facetResults("?q=ACME")).shown).toBe(6);
  });
  it("minFit drops low scores", async () => {
    expect((await facetResults("?minFit=65")).titles).toEqual(["Senior Backend Engineer", "Backend Engineer", "Junior Developer"]);
  });
  it("hidden counts only jobs the other filters kept", async () => {
    const r = await facetResults("?q=platform&salaryMin=1");
    expect(r).toMatchObject({ shown: 0, hidden: { ...none, salary: 1 } });
    expect(r.facets.workMode).toEqual({ remote: 0, hybrid: 0, onsite: 0, unknown: 0 }); // the salary filter still applies
  });
  it("invalid values are ignored", async () => {
    const r = await facetResults(`?salaryMin=abc&salaryMax=-5&workMode=martian&seniority=&yearsMax=99&minFit=200&currency=dollars&unknown=foo&q=${"x".repeat(101)}`);
    expect(r).toMatchObject({ shown: 6, total: 6, currency: "USD", hidden: none });
  });
  it("the 300 limit applies after filtering and sorting", async () => {
    const all = await facetResults("", bulkSearch);
    expect(all).toMatchObject({ total: 320, shown: 320 });
    expect(all.matches).toHaveLength(300);
    expect(all.titles.slice(0, 10).every((t) => Number(t.split(" ")[1]) <= 10)).toBe(true);
    const remote = await facetResults("?workMode=remote", bulkSearch);
    expect(remote).toMatchObject({ total: 320, shown: 310 });
    expect(remote.matches).toHaveLength(300);
    expect(remote.matches.every((m) => m.facets.workMode === "remote")).toBe(true);
  });
  it("without salaries, the profile region decides the currency", async () => {
    expect((await facetResults("?q=bulk", bulkSearch)).currency).toBe("USD");
    await q(`INSERT INTO career_profiles (user_id, data) VALUES ($1, $2)`, [B.id, JSON.stringify({ region: "india" })]);
    expect((await facetResults("", bulkSearch)).currency).toBe("INR");
  });
});

describe("search creation dedupe", () => {
  it("same query and location in any case returns the existing search unchanged; running it reuses it", async () => {
    const r = await searchesPost(post(A.cookie, { query: "frontend ENGINEER", daily: true, remote: true }));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.existing).toBe(true);
    expect(body.search).toMatchObject({ id: searchId, query: "Frontend Engineer", daily: false, remote: false });
    expect((await (await searchesGet(get(A.cookie))).json()).searches).toHaveLength(1);
    expect((await runPost(post(A.cookie, {}), ctx(searchId))).status).toBe(202);
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM job_search_runs WHERE search_id = $1`, [searchId]);
    expect(n).toBe(1);
  });
  it("a different location is a different search", async () => {
    const r = await searchesPost(post(A.cookie, { query: "Frontend Engineer", location: "Bengaluru" }));
    expect(r.status).toBe(201);
    const again = await searchesPost(post(A.cookie, { query: "frontend engineer", location: "bengaluru" }));
    expect(again.status).toBe(200);
    expect((await again.json()).search.id).toBe((await r.json()).search.id);
    expect((await (await searchesGet(get(A.cookie))).json()).searches).toHaveLength(2);
  });
  it("the database refuses a duplicate, and concurrent creates make one search", async () => {
    await expect(q(`INSERT INTO job_searches (user_id, query) VALUES ($1, 'FRONTEND engineer')`, [A.id])).rejects.toMatchObject({ code: "23505" });
    const rs = await Promise.all([1, 2, 3].map(() => searchesPost(post(A.cookie, { query: "Data Engineer" }))));
    const ids = await Promise.all(rs.map(async (r) => (await r.json()).search.id));
    expect(new Set(ids).size).toBe(1);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
  });
  it("editing a search into a duplicate is a plain 409", async () => {
    const [other] = (await (await searchesGet(get(A.cookie))).json()).searches.filter((x: { query: string }) => x.query === "Data Engineer");
    const r = await searchPatch(post(A.cookie, { query: "FRONTEND ENGINEER" }), ctx(other.id));
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/already have a search/);
  });
});
