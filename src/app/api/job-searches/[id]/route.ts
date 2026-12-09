import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { checkSources, SEARCH_FIELDS, SearchBody } from "@/lib/jobsearch/api";
import { SEARCH_COLS } from "@/lib/jobsearch/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, SearchBody, SEARCH_FIELDS);
  if ("response" in body) return body.response;
  const b = body.data;
  const src = b.sources ? checkSources(user, b.sources) : null;
  if (src && "response" in src) return src.response;
  const set: [string, unknown][] = [];
  if (b.query !== undefined) set.push(["query", b.query]);
  if (b.location !== undefined) set.push(["location", b.location]);
  if (b.remote !== undefined) set.push(["remote", b.remote]);
  if (src) set.push(["sources", src.sources]);
  if (b.companies !== undefined) set.push(["companies", JSON.stringify(b.companies)]);
  if (b.daily !== undefined) set.push(["daily", b.daily]);
  const [search] = set.length
    ? await q(`UPDATE job_searches SET ${set.map(([c], i) => `${c} = $${i + 3}`).join(", ")} WHERE id = $1 AND user_id = $2 RETURNING ${SEARCH_COLS}`,
      [id, user.id, ...set.map(([, v]) => v)]).catch((e: { code?: string }) => { if (e.code === "23505") return [null]; throw e; }) // unique (user, query, location)
    : await q(`SELECT ${SEARCH_COLS} FROM job_searches WHERE id = $1 AND user_id = $2`, [id, user.id]);
  if (search === undefined) return notFound();
  if (!search) return apiError("duplicate_search", 409, "You already have a search for this role and location.");
  return Response.json({ search });
});

/** Deletes the search and its hits; matches (and any saved applications) stay. */
export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const rows = await q(`DELETE FROM job_searches WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, user.id]);
  return rows.length ? Response.json({ ok: true }) : notFound();
});
