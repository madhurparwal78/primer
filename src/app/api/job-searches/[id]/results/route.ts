import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { MATCH_SELECT, matchRows, toMatch } from "@/lib/jobsearch/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Status = z.enum(["new", "saved", "dismissed", "applied"]);

/** Best first. ?status= filters; without it, everything except dismissed. */
export const GET = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [s] = await q<{ running: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM job_search_runs r WHERE r.search_id = s.id AND r.status IN ('queued', 'running')) AS running
       FROM job_searches s WHERE s.id = $1 AND s.user_id = $2`, [id, user.id]);
  if (!s) return notFound();
  const status = Status.safeParse(new URL(req.url).searchParams.get("status"));
  const rows = await matchRows(
    `${MATCH_SELECT} JOIN job_search_hits h ON h.listing_id = l.id AND h.search_id = $1
      WHERE m.user_id = $2 AND ${status.success ? "m.status = $3" : "m.status <> 'dismissed'"}
      ORDER BY m.score DESC, l.posted_at DESC NULLS LAST LIMIT 300`,
    status.success ? [id, user.id, status.data] : [id, user.id]);
  return Response.json({ matches: rows.map(toMatch), running: s.running });
});
