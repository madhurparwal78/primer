import type { z } from "zod";
import { q, pool } from "@/lib/db";
import { llmObject } from "@/lib/llm";
import { createInterviewQuestions } from "@/lib/interview";
import { getBlueprint, inferProfile, prepTopics } from "@/lib/blueprints";
import { getProfile } from "@/lib/profile";
import type { Level, StoredTopic } from "@/lib/types";

/** LLM calls the early question job may spend (tech + story); research has its own budget. */
const QUESTION_CALLS = 2;

/**
 * One writer of a goal's interview questions at a time (the early job and research's own pass): the second waits, then
 * createInterviewQuestions sees the first one's rows and is a no-op.
 */
export async function withQuestionLock<T>(goalId: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('interview-questions:' || $1))", [goalId]);
    return await fn();
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('interview-questions:' || $1))", [goalId]).catch(() => {});
    client.release();
  }
}

/**
 * Interactive job queued at job/interview goal creation: write the likely interview questions right away instead of
 * after a full research run (which can wait behind other runs). Topics: the goal's plan if it has one, else the
 * role x level blueprint's prep topics, else the goal title. Returns the number of questions written (0 = had some).
 */
export async function runInterviewQuestions(goalId: string): Promise<number> {
  const [goal] = await q<{
    id: string; user_id: string; title: string; level: Level; topics: StoredTopic[]; context: string | null; kind: string; resume_text: string | null;
  }>(`SELECT id, user_id, title, level, topics, context, kind, resume_text FROM goals WHERE id = $1`, [goalId]);
  if (!goal || goal.kind === "learn") return 0;
  const profile = (await getProfile(goal.user_id)) ?? inferProfile(goal.context ?? goal.resume_text ?? goal.title, goal.level);
  const blueprint = getBlueprint(profile.roleFamily, profile.level, profile.region);
  const topics = goal.topics.length ? goal.topics : (blueprint ? prepTopics(blueprint, 5) : [goal.title]).map((name) => ({ name }));
  let calls = 0;
  const llm = async <T>(schema: z.ZodType<T>, prompt: string): Promise<T> => {
    calls++;
    return (await llmObject(schema, "You are an expert interviewer. Respond only with JSON matching the schema.", prompt)).output;
  };
  return withQuestionLock(goal.id, () =>
    createInterviewQuestions({ goal, blueprint, userId: goal.user_id, topics, callsLeft: () => QUESTION_CALLS - calls, llm }));
}
