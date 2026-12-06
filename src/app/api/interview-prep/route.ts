import { z } from "zod";
import { apiError, authed, readJson } from "@/lib/http";
import { createInterviewGoal, goalLimit } from "@/lib/goals";
import { getResume, resumeText } from "@/lib/resume";
import { startResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Text = z.string().trim().min(50).max(20_000);
const Body = z.object({
  jobText: Text.optional(),
  resume: z.union([z.literal("saved"), z.object({ text: Text })]).optional(),
  level: z.enum(["beginner", "intermediate", "advanced"]).optional(),
}).refine((b) => b.jobText || b.resume, { path: ["jobText"] });

/** Interview prep from a job description and/or resume: a private 'interview' goal + a research run that writes questions. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, {
    jobText: "Paste a job description or a resume (each 50 to 20,000 characters).",
    resume: "Use your saved resume, or paste resume text (50 to 20,000 characters).",
    level: "Pick a level: beginner, intermediate or advanced.",
  });
  if ("response" in body) return body.response;
  const { jobText, resume, level } = body.data;
  let text: string | null = null;
  if (resume === "saved") {
    const saved = (await getResume(user.id)).resume;
    if (!saved) return apiError("no_resume", 404, "Add your resume first, or paste its text.");
    text = resumeText(saved);
  } else if (resume) text = resume.text;
  const limited = await goalLimit(user.id);
  if (limited) return limited;
  const goalId = await createInterviewGoal(user.id, { jobText: jobText ?? null, resumeText: text, level });
  const { runId, researchError } = await startResearch(goalId);
  return Response.json({ goalId, runId, ...(researchError ? { researchError } : {}) }, { status: 201 });
});
