import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { groundedQuiz, nameTheSource } from "@/lib/rag";

export const GEN_FAILED = "Couldn't write new questions right now. Try again in a few minutes.";
const MAX_NEW = 10;

const GenSchema = z.object({
  items: z.array(z.object({
    index: z.number(),
    question: z.string(),
    choices: z.array(z.string()),
    answerIndex: z.number(),
    explanation: z.string().optional(),
  })),
});

const SYSTEM = "You write recall quizzes for learners. Respond only with JSON matching the schema. Every question must be " +
  "answerable from its item's text alone; never use outside facts.";

type Src = { id: string; title: string; text: string };

export const genPrompt = (items: Src[]) =>
  `[[QUESTIONS n=${items.length}]]\nFor each item below write one multiple-choice question (3-4 choices, one correct) ` +
  `answerable from that item's text only, with a one-sentence explanation. Return {items: [{index, question, choices, ` +
  `answerIndex, explanation}]}.\n\n${items.map((it, i) => `#${i} ${it.title}\n${it.text.replace(/\s+/g, " ").slice(0, 600)}`).join("\n\n")}`;

/** Model output → grounded quizzes (same checks as research quizzes: the right answer must share a word with the item). Pure. */
export function groundGenerated(items: Src[], out: z.infer<typeof GenSchema>) {
  const seen = new Set<number>();
  return out.items.flatMap((o) => {
    const it = items[o.index];
    if (!it || seen.has(o.index)) return [];
    const quiz = nameTheSource(groundedQuiz(o, `${it.title} ${it.text}`), it.title);
    if (!quiz) return [];
    seen.add(o.index);
    return [{ itemId: it.id, ...quiz }];
  });
}

/** Queue a top-up for a goal the caller owns, within QUESTION_GEN_DAILY_CAP. */
export function requestQuestionGen(userId: string, goalId: string): Promise<{ id: string } | "daily_limit"> {
  return cappedJob({
    userId, table: "question_gens", cap: config.QUESTION_GEN_DAILY_CAP, queue: "question-gen", failMsg: GEN_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(`INSERT INTO question_gens (user_id, goal_id) VALUES ($1, $2) RETURNING id`, [userId, goalId])).rows[0].id,
  });
}

/** Worker job: one LLM call over up to 10 of the goal's best items that have no quiz yet; grounded ones are stored. */
export async function runQuestionGen(id: string): Promise<void> {
  const [job] = await q<{ goal_id: string }>(
    `UPDATE question_gens SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING goal_id`, [id]);
  if (!job) return;
  try {
    const items = await q<Src>(
      `SELECT ci.id, ci.title, concat_ws(' ', ci.summary, array_to_string(ci.key_points, ' ')) AS text
         FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
        WHERE gi.goal_id = $1 AND length(ci.summary) >= 80 AND NOT EXISTS (SELECT 1 FROM quiz_questions qq WHERE qq.item_id = ci.id)
        ORDER BY gi.relevance DESC, ci.id LIMIT $2`, [job.goal_id, MAX_NEW]);
    let added = 0;
    if (items.length) {
      const { output } = await llmObject(GenSchema, SYSTEM, genPrompt(items));
      const quizzes = groundGenerated(items, output);
      if (quizzes.length) {
        await q(
          `INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation, generated)
           SELECT u.item_id, u.question, ARRAY(SELECT jsonb_array_elements_text(u.choices::jsonb)), u.answer_index, u.explanation, true
             FROM unnest($1::uuid[], $2::text[], $3::text[], $4::int[], $5::text[]) AS u(item_id, question, choices, answer_index, explanation)`,
          [quizzes.map((x) => x.itemId), quizzes.map((x) => x.question), quizzes.map((x) => JSON.stringify(x.choices)),
            quizzes.map((x) => x.answerIndex), quizzes.map((x) => x.explanation)],
        );
      }
      added = quizzes.length;
    }
    console.log(`[questions] ${id}: ${added}/${items.length} grounded MCQs added`);
    await q(`UPDATE question_gens SET status = 'ready', added = $2, updated_at = now() WHERE id = $1`, [id, added]);
  } catch (e) {
    console.error(`[questions] ${id} failed:`, e);
    await q(`UPDATE question_gens SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [id, GEN_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}
