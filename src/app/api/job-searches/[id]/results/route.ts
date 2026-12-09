import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { MATCH_SELECT, matchRows, toMatch } from "@/lib/jobsearch/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Status = z.enum(["new", "saved", "dismissed", "applied"]);
const Within = z.enum(["1", "3", "7", "30"]).transform(Number);

/**
 * ?status= filters; without it, everything except dismissed. ?postedWithin=1|3|7|30 keeps listings posted in the last N days,
 * and `undated` counts the ones dropped only for having no date. ?sort=newest orders by posting date; the default is best match.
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
  const order = sp.get("sort") === "newest" ? "l.posted_at DESC NULLS LAST, m.score DESC" : "m.score DESC, l.posted_at DESC NULLS LAST";
  const [rows, undated] = await Promise.all([
    within.success
      ? matchRows(`${MATCH_SELECT} ${hits} AND l.posted_at >= now() - make_interval(days => $${args.length + 1}) ORDER BY ${order} LIMIT 300`, [...args, within.data])
      : matchRows(`${MATCH_SELECT} ${hits} ORDER BY ${order} LIMIT 300`, args),
    within.success
      ? q<{ n: number }>(`SELECT count(*)::int AS n FROM job_matches m JOIN job_listings l ON l.id = m.listing_id ${hits} AND l.posted_at IS NULL`, args)
      : [{ n: 0 }],
  ]);
  return Response.json({ matches: rows.map(toMatch), running: s.running, undated: undated[0].n });
});
