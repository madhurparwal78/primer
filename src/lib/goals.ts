import { q, LOCAL_USER, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import type { Level } from "@/lib/types";

/** Goal from a pasted job description. No LLM: the research PLAN reads goals.context later. */
export async function createGoalFromJob(input: { jobText: string; level?: Level; minutesPerDay?: number }): Promise<string> {
  const firstLine = input.jobText.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = `Prepare for: ${firstLine.slice(0, 80).trim()}`;
  const [vec] = await embed([`${title} ${input.jobText.slice(0, 1000)}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, context, embedding)
     VALUES ($1, $2, $3, $4, $5, $6::vector) RETURNING id`,
    [LOCAL_USER, title, input.level ?? "intermediate", input.minutesPerDay ?? 20, input.jobText, toVec(vec)],
  );
  return row.id;
}
