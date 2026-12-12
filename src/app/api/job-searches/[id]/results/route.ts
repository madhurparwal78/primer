import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { MATCH_SELECT, cacheFacets, filterResults, matchRows, resultFilters, topCurrency } from "@/lib/jobsearch/api";
import { getProfile } from "@/lib/profile";
import type { ResultsResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Status = z.enum(["new", "saved", "dismissed", "applied"]);
const Within = z.enum(["1", "3", "7", "30"]).transform(Number);

/** Rows read per request: the highest-fit matches; every JS filter runs over these. */
const MAX_ROWS = 3000;

/**
 * ?status= filters; without it, everything except dismissed. ?postedWithin=1|3|7|30 keeps listings posted in the last N days,
 * and `undated` counts the ones dropped only for having no date. Those two run in SQL over the top 3,000 by fit; the facet
 * filters (resultFilters: q, salary, workMode, seniority, yearsMax, minFit, unknown) run on the rows after, then
 * ?sort=newest|best match, then the first 300.
 */
export const GET = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [s] = await q<{ running: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM job_search_runs r WHERE r.search_id = s.id AND r.status IN ('queued', 'running')) AS running
       FROM job_searches s WHERE s.id = $1 AND s.user_id = $2`, [id, user.id]);
  if (!s) return notFound();
  const sp = new URL(req.url).searchParams;
  const status = Status.safeParse(sp.get("status"));
  const within = Within.safeParse(sp.get("postedWithin"));
  const args: unknown[] = status.success ? [id, user.id, status.data] : [id, user.id];
  const hits = `JOIN job_search_hits h ON h.listing_id = l.id AND h.search_id = $1
    WHERE m.user_id = $2 AND ${status.success ? "m.status = $3" : "m.status <> 'dismissed'"}`;
  const order = `ORDER BY m.score DESC, l.posted_at DESC NULLS LAST, l.id LIMIT ${MAX_ROWS}`;
  const [rows, undated] = await Promise.all([
    within.success
      ? matchRows(`${MATCH_SELECT} ${hits} AND l.posted_at >= now() - make_interval(days => $${args.length + 1}) ${order}`, [...args, within.data])
      : matchRows(`${MATCH_SELECT} ${hits} ${order}`, args),
    within.success
      ? q<{ n: number }>(`SELECT count(*)::int AS n FROM job_matches m JOIN job_listings l ON l.id = m.listing_id ${hits} AND l.posted_at IS NULL`, args)
      : [{ n: 0 }],
  ]);
  await cacheFacets(rows);
  const filters = resultFilters(sp);
  const currency = filters.currency ?? topCurrency(rows) ?? ((await getProfile(user.id))?.region === "india" ? "INR" : "USD");
  const result = filterResults(rows, filters, currency, sp.get("sort") === "newest" ? "newest" : "match");
  return Response.json({ ...result, running: s.running, undated: undated[0].n, currency } satisfies ResultsResponse);
});
