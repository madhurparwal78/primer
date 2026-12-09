import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { getResume } from "@/lib/resume";
import { requestTailor } from "@/lib/tailor";
import { config } from "@/lib/config";
import type { TailorResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ goalId: z.guid().optional(), jobText: z.string().trim().min(50).max(20_000).optional() })
  .refine((b) => b.goalId || b.jobText, { path: ["jobText"] });

/** Queue a tailoring of the saved resume for a job (pasted text, or a job/interview goal's description). 202 {id}. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, {
    goalId: "Pick one of your job goals.",
    jobText: "Paste the job description (at least 50 characters, at most 20,000), or pick a job goal.",
  });
  if ("response" in body) return body.response;
  let jobText = body.data.jobText;
  const goalId = body.data.goalId ?? null;
  if (goalId) {
    const [g] = await q<{ context: string | null }>(`SELECT context FROM goals WHERE id = $1 AND user_id = $2`, [goalId, user.id]);
    if (!g) return notFound();
    jobText ??= g.context ?? undefined;
    if (!jobText) return apiError("not_a_job_goal", 422, "Tailoring needs a goal made from a job description, or paste the job text.");
  }
  const { resume } = await getResume(user.id);
  if (!resume) return apiError("no_resume", 404, "Add your resume first, then tailor it.");
  const r = await requestTailor(user.id, { goalId, jobText: jobText!, resume });
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can tailor up to ${config.TAILOR_DAILY_CAP} times a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

/**
 * Recent tailorings, so results survive a reload: newest 10 {id, status, goalId, title, createdAt, scoreBefore,
 * scoreAfter}; `?latest=1` (optionally `&goalId=`) → the newest one in full {job: {id, status, error?, result?, ...}}.
 */
export const GET = authed(async (user, req) => {
  const url = new URL(req.url);
  const goalId = url.searchParams.get("goalId");
  if (goalId && !z.guid().safeParse(goalId).success) return apiError("invalid_goal_id", 400, "Pick one of your job goals.");
  const rows = await q<{ id: string; status: string; error: string | null; goal_id: string | null; job_text: string; created_at: Date; result: TailorResult | null }>(
    `SELECT id, status, error, goal_id, left(job_text, 300) AS job_text, created_at, result FROM tailor_jobs
      WHERE user_id = $1 AND ($2::uuid IS NULL OR goal_id = $2) ORDER BY created_at DESC LIMIT 10`, [user.id, goalId]);
  const head = (r: (typeof rows)[number]) => ({
    id: r.id, status: r.status, goalId: r.goal_id, createdAt: r.created_at.toISOString(),
    title: r.job_text.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 120) ?? "",
  });
  if (url.searchParams.get("latest")) {
    const r = rows[0];
    if (!r) return Response.json({ job: null });
    return Response.json({ job: { ...head(r), ...(r.error ? { error: r.error } : {}), ...(r.result ? { result: r.result } : {}) } });
  }
  return Response.json({ jobs: rows.map((r) => ({ ...head(r), scoreBefore: r.result?.scoreBefore ?? null, scoreAfter: r.result?.scoreAfter ?? null })) });
});
