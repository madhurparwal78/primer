import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { getResume } from "@/lib/resume";
import { requestTailor } from "@/lib/tailor";
import { config } from "@/lib/config";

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
