import { q, toVec } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError } from "@/lib/http";
import { embed } from "@/lib/embed";
import { yearsRequired } from "@/lib/jobsearch/search";
import { getProfile } from "@/lib/profile";
import type { CareerLevel, CareerProfile, Level } from "@/lib/types";

const FROM_CAREER: Record<CareerLevel, Level> = { fresher: "beginner", mid: "intermediate", senior: "advanced", staff: "advanced", manager: "advanced" };

/**
 * Level of a job/interview goal: the career profile's level when there is one (the UI's generic level picker defaults
 * to "beginner", which mislabelled mid-level users), else the job's stated years (5+ advanced, 2+ intermediate, less
 * beginner), else the requested level, else intermediate.
 */
export function goalLevel(profile: Pick<CareerProfile, "level"> | null, jobText: string | null, requested?: Level): Level {
  if (profile) return FROM_CAREER[profile.level];
  const years = jobText ? yearsRequired(jobText) : null;
  if (years != null) return years >= 5 ? "advanced" : years >= 2 ? "intermediate" : "beginner";
  return requested ?? "intermediate";
}

/**
 * The role line of a pasted job: its first line, cut at the first sentence end, " | " or a section heading
 * ("Junior Data Analyst at Acme. Requirements: SQL…" → "Junior Data Analyst at Acme"), at most 80 characters. Pure.
 */
export function jobHeadline(jobText: string): string {
  const first = jobText.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const cut = first.split(/(?<=[\p{L}\p{N})])\.\s|\s\|\s|\s[-–—]\s(?=(?:about|requirements?|responsibilities|we\b))|\b(?:requirements?|responsibilities|qualifications|about the role)\s*:/iu)[0];
  return (cut.trim() || first).slice(0, 80).trim();
}

/** Goal from a pasted job description. No LLM: the research PLAN reads goals.context later. */
export async function createGoalFromJob(userId: string, input: { jobText: string; level?: Level; minutesPerDay?: number }): Promise<string> {
  const title = `Prepare for: ${jobHeadline(input.jobText)}`;
  const [vec] = await embed([`${title} ${input.jobText.slice(0, 1000)}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, context, embedding, kind)
     VALUES ($1, $2, $3, $4, $5, $6::vector, 'job') RETURNING id`,
    [userId, title, goalLevel(await getProfile(userId), input.jobText, input.level), input.minutesPerDay ?? 20, input.jobText, toVec(vec)],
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
    [userId, title, goalLevel(await getProfile(userId), input.jobText, input.level), input.jobText, input.resumeText, toVec(vec)],
  );
  return row.id;
}

/** 429 once a user has MAX_GOALS_PER_USER goals, else null. */
export async function goalLimit(userId: string): Promise<Response | null> {
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM goals WHERE user_id = $1`, [userId]);
  if (n < config.MAX_GOALS_PER_USER) return null;
  return apiError("goal_limit", 429, `You can have up to ${config.MAX_GOALS_PER_USER} goals. Delete one to add another.`);
}
