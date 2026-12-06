import { z } from "zod";
import { matchResume } from "@/lib/resume";
import { apiError, authed, notFound } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, req) => {
  const goalId = new URL(req.url).searchParams.get("goalId") ?? "";
  if (!z.guid().safeParse(goalId).success) return notFound();
  const r = await matchResume(user.id, goalId);
  if (r === "no_goal") return notFound();
  if (r === "no_resume") return apiError("no_resume", 404, "Add your resume first to see how it matches.");
  if (r === "not_job") return apiError("not_a_job_goal", 422, "Resume matching works for goals made from a job description.");
  return Response.json(r);
});
