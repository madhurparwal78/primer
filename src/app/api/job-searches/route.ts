import { q } from "@/lib/db";
import { apiError, authed, readJson } from "@/lib/http";
import { checkSources, MAX_SEARCHES, SEARCH_FIELDS, SearchBody } from "@/lib/jobsearch/api";
import { SEARCH_COLS } from "@/lib/jobsearch/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => {
  const searches = await q(`SELECT ${SEARCH_COLS} FROM job_searches WHERE user_id = $1 ORDER BY created_at DESC`, [user.id]);
  return Response.json({ searches });
});

const SAME = `user_id = $1 AND lower(query) = lower($2) AND lower(coalesce(location, '')) = lower(coalesce($3, ''))`;

/** 201 {search}. If the user already has this query + location (any case), 200 {search, existing: true} with it unchanged. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, SearchBody.required({ query: true }), SEARCH_FIELDS);
  if ("response" in body) return body.response;
  const b = body.data;
  const src = checkSources(user, b.sources);
  if ("response" in src) return src.response;
  const existing = () => q(`SELECT ${SEARCH_COLS} FROM job_searches WHERE ${SAME}`, [user.id, b.query, b.location ?? null]);
  const [same] = await existing();
  if (same) return Response.json({ search: same, existing: true });
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM job_searches WHERE user_id = $1`, [user.id]);
  if (n >= MAX_SEARCHES) return apiError("too_many_searches", 409, `You can keep up to ${MAX_SEARCHES} job searches. Delete one first.`);
  const [search] = await q(
    `INSERT INTO job_searches (user_id, query, location, remote, sources, companies, daily) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, lower(query), lower(coalesce(location, ''))) DO NOTHING RETURNING ${SEARCH_COLS}`,
    [user.id, b.query, b.location ?? null, b.remote ?? false, src.sources, JSON.stringify(b.companies ?? []), b.daily ?? false],
  );
  if (search) return Response.json({ search }, { status: 201 });
  // Lost a race with a concurrent create of the same search.
  const [raced] = await existing();
  return Response.json({ search: raced, existing: true });
});
