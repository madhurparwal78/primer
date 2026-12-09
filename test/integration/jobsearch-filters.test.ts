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

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string, qs = "") => new Request(`http://localhost:3000/x${qs}`, { headers: { cookie } });
const post = (cookie: string, body: unknown) => new Request("http://localhost:3000/x", {
  method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

let A: { cookie: string; id: string };
let searchId = "";

// Four listings: posted 2 days ago (score 50), 10 days ago (score 90), 40 days ago (score 70) and undated (score 80).
beforeAll(async () => {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email: "a-jsfilters@example.com", password: "correct horse battery" }, returnHeaders: true });
  A = { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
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
});
afterAll(async () => {
  await q(`DELETE FROM job_listings WHERE external_id LIKE 'jsf-%'`);
  await wipeUser(A.id);
  await q(`DELETE FROM "user" WHERE id = $1`, [A.id]);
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
