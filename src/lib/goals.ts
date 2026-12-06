import { q, toVec } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError } from "@/lib/http";
import { embed } from "@/lib/embed";
import type { Level } from "@/lib/types";

/** Goal from a pasted job description. No LLM: the research PLAN reads goals.context later. */
export async function createGoalFromJob(userId: string, input: { jobText: string; level?: Level; minutesPerDay?: number }): Promise<string> {
  const firstLine = input.jobText.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = `Prepare for: ${firstLine.slice(0, 80).trim()}`;
  const [vec] = await embed([`${title} ${input.jobText.slice(0, 1000)}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, context, embedding, kind)
     VALUES ($1, $2, $3, $4, $5, $6::vector, 'job') RETURNING id`,
    [userId, title, input.level ?? "intermediate", input.minutesPerDay ?? 20, input.jobText, toVec(vec)],
  );
  return row.id;
}

/** Interview-prep goal: the job text (goals.context) and a private snapshot of the resume text. No LLM. */
export async function createInterviewGoal(userId: string, input: { jobText: string | null; resumeText: string | null; level?: Level }): Promise<string> {
  const firstLine = (input.jobText ?? input.resumeText ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = `Interview prep: ${firstLine.slice(0, 80).trim() || "my next role"}`;
  const [vec] = await embed([`${title} ${(input.jobText ?? input.resumeText ?? "").slice(0, 1000)}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, context, resume_text, embedding, kind)
     VALUES ($1, $2, $3, 20, $4, $5, $6::vector, 'interview') RETURNING id`,
    [userId, title, input.level ?? "intermediate", input.jobText, input.resumeText, toVec(vec)],
  );
  return row.id;
}

/** 429 once a user has MAX_GOALS_PER_USER goals, else null. */
export async function goalLimit(userId: string): Promise<Response | null> {
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM goals WHERE user_id = $1`, [userId]);
  if (n < config.MAX_GOALS_PER_USER) return null;
  return apiError("goal_limit", 429, `You can have up to ${config.MAX_GOALS_PER_USER} goals. Delete one to add another.`);
}
