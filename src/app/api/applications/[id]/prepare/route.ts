import { z } from "zod";
import { q } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError, authed, notFound } from "@/lib/http";
import { getResume } from "@/lib/resume";
import { requestPrep } from "@/lib/jobsearch/prep";
import { pool } from "@/lib/db";
import { logEvents } from "@/lib/applications";
import type { ApplyPrepResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
type App = { url: string | null; job_text: string | null; notes: string };
const app = async (userId: string, id: string) =>
  z.guid().safeParse(id).success ? (await q<App>(`SELECT url, job_text, notes FROM applications WHERE id = $1 AND user_id = $2`, [id, userId]))[0] : undefined;

/** Queue apply prep (cover letter, screening answers, tailored resume). 202 {id}. The user applies themselves. */
export const POST = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  const a = await app(user.id, id);
  if (!a) return notFound();
  const jobText = a.job_text?.trim() || (a.notes.trim().length >= 50 ? a.notes.trim() : "");
  if (!jobText) return apiError("no_job_text", 422, "Paste the job description into this application's notes (at least 50 characters), then prepare.");
  const { resume } = await getResume(user.id);
  if (!resume) return apiError("no_resume", 404, "Add your resume first, then prepare.");
  const r = await requestPrep(user.id, { applicationId: id, jobText: jobText.slice(0, 20_000), resume, applyUrl: a.url ?? "" });
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can prepare up to ${config.APPLY_PREP_DAILY_CAP} applications a day. Try again tomorrow.`);
  await logEvents(pool, id, [{ kind: "prepared" }]);
  return Response.json(r, { status: 202 });
});

export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!(await app(user.id, id))) return notFound();
  const [row] = await q<{ status: string; error: string | null; result: ApplyPrepResult | null }>(
    `SELECT status, error, result FROM apply_preps WHERE application_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`, [id, user.id]);
  if (!row) return Response.json({ status: "none" });
  return Response.json({ status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.result ? { result: row.result } : {}) });
});
