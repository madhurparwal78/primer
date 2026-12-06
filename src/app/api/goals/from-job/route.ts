import { z } from "zod";
import { createGoalFromJob } from "@/lib/goals";
import { authed, readJson } from "@/lib/http";
import { goalLimit } from "@/lib/goals";
import { startResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  jobText: z.string().trim().min(50).max(20_000),
  level: z.enum(["beginner", "intermediate", "advanced"]).optional(),
  minutesPerDay: z.number().int().min(5).max(240).optional(),
  autoResearch: z.boolean().default(true),
});

export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, {
    jobText: "Paste the job description (at least 50 characters, at most 20,000).",
    level: "Pick a level: beginner, intermediate or advanced.",
    minutesPerDay: "Pick between 5 and 240 minutes.",
  });
  if ("response" in body) return body.response;
  const limited = await goalLimit(user.id);
  if (limited) return limited;
  const { autoResearch, ...input } = body.data;
  const id = await createGoalFromJob(user.id, input);
  return Response.json({ id, ...(autoResearch ? await startResearch(id) : { runId: null }) }, { status: 201 });
});
