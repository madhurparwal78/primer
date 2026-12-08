import { z } from "zod";
import { q } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError, authed, notFound } from "@/lib/http";
import { requestJobSearch } from "@/lib/jobsearch/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Queue a run (an already-active run is returned). 202 {runId}. */
export const POST = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  if (!(await q(`SELECT 1 FROM job_searches WHERE id = $1 AND user_id = $2`, [id, user.id])).length) return notFound();
  const r = await requestJobSearch(user.id, id);
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can run up to ${config.JOB_SEARCH_DAILY_CAP} job searches a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});
