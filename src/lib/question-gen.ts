import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { defineJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { MCQ_RULES, groundedQuiz, nameTheSource } from "@/lib/rag";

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

/** CS fundamentals and DSA topics (fresher technical rounds): question-gen writes concept MCQs for these first. */
export const FUNDAMENTALS = /\b(oops?|object[- ]oriented|dbms|sql|database|operating systems?|os|computer networks?|networking|data structures?|algorithms?|dsa|arrays?|strings?|hash\w*|trees?|graphs?|recursion|sorting|linked lists?|stacks?|queues?|dynamic programming|complexity|big[- ]o)\b/i;

// Postgres ARE: \y is a word boundary (JS \b); same terms, case-insensitive via ~*.
const PG_FUNDAMENTALS = FUNDAMENTALS.source.replace(/\\b/g, "\\y");

export const genPrompt = (items: Src[], fundamentals = false) =>
  `For each item below write one multiple-choice question (3-4 choices, one correct) ` +
  `whose facts come from that item's text only, with a one-sentence explanation. ${MCQ_RULES} Return {items: [{index, ` +
  `question, choices, answerIndex, explanation}]}.` +
  (fundamentals
    ? ` These are CS fundamentals / data structures and algorithms items for a technical interview: ask conceptual ` +
      `questions (what a structure or concept does, its time complexity, when to use it, how it behaves on an example), the ` +
      `way placement tests and interviewers ask them; never trivia about the article itself.`
    : "") +
  `\n\n${items.map((it, i) => `#${i} ${it.title}\n${it.text.replace(/\s+/g, " ").slice(0, 600)}`).join("\n\n")}`;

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

/** MCQ top-up job: one LLM call over up to 10 of the goal's best items that have no quiz yet; grounded ones are stored. */
export const questionGenJob = defineJob<{ goal_id: string }>({
  table: "question_gens", queue: "question-gen", tag: "questions", cap: () => config.QUESTION_GEN_DAILY_CAP, failMsg: GEN_FAILED, claim: "goal_id",
  work: async (job, id) => {
    const [{ kind }] = await q<{ kind: string }>(`SELECT kind FROM goals WHERE id = $1`, [job.goal_id]);
    // Job/interview goals: CS fundamentals and DSA items first (topic or title), as concept questions.
    const hiring = kind !== "learn";
    const items = await q<Src & { fundamentals: boolean }>(
      `SELECT ci.id, ci.title, concat_ws(' ', ci.summary, array_to_string(ci.key_points, ' ')) AS text,
              ($3 AND (coalesce(gi.topic, '') ~* $4 OR ci.title ~* $4)) AS fundamentals
         FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
        WHERE gi.goal_id = $1 AND ci.hidden_at IS NULL AND length(ci.summary) >= 80 AND NOT EXISTS (SELECT 1 FROM quiz_questions qq WHERE qq.item_id = ci.id)
        ORDER BY 4 DESC, gi.relevance DESC, ci.id LIMIT $2`, [job.goal_id, MAX_NEW, hiring, PG_FUNDAMENTALS]);
    let added = 0;
    if (items.length) {
      const { output } = await llmObject(GenSchema, { task: "questions", n: items.length }, SYSTEM, genPrompt(items, items.some((x) => x.fundamentals)));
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
    return { added };
  },
});

/** Queue a top-up for a goal the caller owns, within QUESTION_GEN_DAILY_CAP. */
export const requestQuestionGen = (userId: string, goalId: string) =>
  questionGenJob.request(userId, async (c) => (await c.query<{ id: string }>(`INSERT INTO question_gens (user_id, goal_id) VALUES ($1, $2) RETURNING id`, [userId, goalId])).rows[0].id);
