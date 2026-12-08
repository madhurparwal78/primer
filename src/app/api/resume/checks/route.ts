import { z } from "zod";
import { checksFor } from "@/lib/resume-checks";
import { apiError, authed, notFound } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?goalId= (optional): a job goal adds the knock-out years check and the recruiter search match. */
export const GET = authed(async (user, req) => {
  const goalId = new URL(req.url).searchParams.get("goalId") || null;
  if (goalId && !z.guid().safeParse(goalId).success) return notFound();
  const r = await checksFor(user.id, goalId);
  if (r === "no_goal") return notFound();
  if (r === "no_resume") return apiError("no_resume", 404, "Add your resume first to check it.");
  return Response.json(r);
});
