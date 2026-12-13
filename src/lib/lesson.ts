// Beginner mini-lessons: one per topic, grounded only in fetched text (Wikipedia + the topic's best readable page), shared
// across users and goals as a content_items row (type 'lesson', external_id lessonKey). The quick check is a normal
// quiz_questions row, so answers feed mastery and wrong ones come back in review.
import { z } from "zod";
import { q, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import type { LlmCall } from "@/lib/llm";
import { BANNED, MCQ_RULES, STYLE, clip, groundedFlow, groundedPoints, groundedQuiz, groundedSummary, nameTheSource, type Quiz } from "@/lib/rag";
import { sentences } from "@/lib/text";
import type { LessonImage, LessonSource } from "@/lib/connectors/wikipedia";
import type { Level, StoredTopic } from "@/lib/types";

export const LessonSchema = z.object({
  lessons: z.array(z.object({
    index: z.number(),
    what: z.string().optional(),
    steps: z.array(z.string()).nullable().optional(),
    example: z.string().nullable().optional(),
    keyPoints: z.array(z.string()).optional(),
    quiz: z.object({ question: z.string(), choices: z.array(z.string()), answerIndex: z.number(), explanation: z.string().optional() }).nullable().optional(),
  })),
});

/** content_items.lesson: what the usual columns can't hold. */
export type LessonBody = { example: string | null; image: LessonImage | null; sources: { title: string; url: string }[] };
export type GroundedLesson = { what: string; steps: string[] | null; keyPoints: string[]; example: string | null; quiz: Quiz | null };

/** Cache key: one lesson per normalized topic name and level, whoever asks. */
export const lessonKey = (topic: string, level: string) => `lesson:${level}:${topic.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim()}`;

const LESSON_BATCH = 3;

export function lessonPrompt(goal: { title: string; level: string }, items: { name: string; objectives?: string[]; text: string }[]): string {
  return (
    `Goal: ${goal.title} (${goal.level})\nWrite one mini-lesson per topic for a complete beginner, using ONLY the topic's ` +
    `source text below; leave out anything it doesn't say. For EVERY topic give: index, what (2-3 plain sentences: what ` +
    `it is and why it matters, no jargon left unexplained), steps (how it works as 3-6 ordered short steps, each <=90 ` +
    `chars, or null if it has no process), example (one worked example taken from the text: a short code snippet or a ` +
    `calculation with its numbers, <=500 chars, or null), keyPoints (3-5 short standalone facts, each <=160 chars), and a ` +
    `quiz: one multiple-choice quick check (3-4 choices) a beginner can answer after this lesson. ${MCQ_RULES}\n\n` +
    `${STYLE}\n\n` +
    items.map((it, i) => `#${i} ${it.name}${it.objectives?.length ? ` (${it.objectives.join("; ")})` : ""}\n${it.text.replace(/\s+/g, " ")}`).join("\n\n")
  );
}

/**
 * Keep only what the source supports and the house style allows (BANNED): sentences of `what`, steps, key points, the example and the quiz each pass the
 * grounded* checks; a lesson without a grounded explanation, or with neither steps nor 2 key points, is dropped. Pure.
 */
export function groundLesson(raw: z.infer<typeof LessonSchema>["lessons"][number], source: string, title: string): GroundedLesson | null {
  const what = clip(sentences((raw.what ?? "").replace(/\s+/g, " ").trim()).filter((s) => !BANNED.test(s) && groundedSummary(s, source)).join(" "), 500);
  if (!what) return null;
  const steps = groundedFlow(raw.steps, source);
  const keyPoints = groundedPoints(raw.keyPoints, source);
  if (!steps && keyPoints.length < 2) return null;
  const ex = raw.example?.trim();
  const example = ex && groundedSummary(ex, source) ? ex.slice(0, 700) : null;
  return { what, steps, keyPoints, example, quiz: nameTheSource(groundedQuiz(raw.quiz, source), title) };
}

/**
 * Every topic gets its lesson linked first in its block: cached ones are linked at once (no call); missing ones are
 * grounded in `source` (+ `extra`, the topic's best readable page) and written LESSON_BATCH per call while
 * `callsLeft()` allows. Returns the number of lessons written.
 */
export async function ensureLessons(o: {
  goal: { id: string; title: string; level: Level };
  topics: StoredTopic[];
  runId: string;
  llm: LlmCall;
  callsLeft: () => number;
  source: (t: StoredTopic) => Promise<LessonSource | null>;
  extra?: (t: StoredTopic) => { title: string; url: string; text: string } | null;
}): Promise<number> {
  const linkLessons = (rows: { id: string; topic: string }[]) => rows.length && q(
    `INSERT INTO goal_items (goal_id, item_id, topic, relevance, run_id)
     SELECT $1, u.id, u.topic, 1, $4 FROM unnest($2::uuid[], $3::text[]) AS u(id, topic)
     ON CONFLICT (goal_id, item_id) DO UPDATE SET topic = EXCLUDED.topic, relevance = 1`,
    [o.goal.id, rows.map((r) => r.id), rows.map((r) => r.topic), o.runId],
  );
  const keyOf = (t: StoredTopic) => lessonKey(t.name, o.goal.level);
  const have = new Map((await q<{ id: string; external_id: string }>(
    `SELECT id, external_id FROM content_items WHERE type = 'lesson' AND external_id = ANY($1)`, [o.topics.map(keyOf)],
  )).map((r) => [r.external_id, r.id]));
  await linkLessons(o.topics.filter((t) => have.has(keyOf(t))).map((t) => ({ id: have.get(keyOf(t))!, topic: t.name })));

  const missing = o.topics.filter((t) => !have.has(keyOf(t)));
  if (!missing.length || o.callsLeft() <= 0) return 0;
  const todo: { t: StoredTopic; src: LessonSource; extra: { title: string; url: string; text: string } | null; text: string }[] = [];
  for (const t of missing) {
    const src = await o.source(t).catch(() => null);
    if (!src) continue;
    const extra = o.extra?.(t) ?? null;
    todo.push({ t, src, extra, text: `${src.text.slice(0, 4500)}${extra ? `\n${extra.text.slice(0, 2000)}` : ""}` });
  }
  let written = 0;
  for (let s = 0; s < todo.length && o.callsLeft() > 0; s += LESSON_BATCH) {
    const batch = todo.slice(s, s + LESSON_BATCH);
    let out: z.infer<typeof LessonSchema>["lessons"] = [];
    try {
      out = (await o.llm(LessonSchema, { task: "lesson", n: batch.length }, lessonPrompt(o.goal, batch.map((b) => ({ ...b.t, text: b.text }))))).lessons;
    } catch (e) {
      console.warn("[research] lesson batch failed:", e);
      continue;
    }
    const done = batch.flatMap((b, i) => {
      const raw = out.find((x) => x.index === i);
      const lesson = raw && groundLesson(raw, `${b.t.name} ${b.text}`, b.t.name);
      return lesson ? [{ ...b, lesson }] : [];
    });
    if (!done.length) continue;
    const vecs = await embed(done.map((d) => `${d.t.name}: ${d.lesson.what}`));
    for (const [i, d] of done.entries()) {
      const key = keyOf(d.t);
      const body: LessonBody = {
        example: d.lesson.example, image: d.src.image,
        sources: [{ title: d.src.title, url: d.src.url }, ...(d.extra ? [{ title: d.extra.title, url: d.extra.url }] : [])],
      };
      const [row] = await q<{ id: string }>(
        `INSERT INTO content_items (type, canonical_url, external_id, title, summary, source, topic, difficulty, quality, curated, license,
                                    attribution, embedding, about, key_points, flow, role, lesson)
         VALUES ('lesson', $1, $2, $3, $4, 'lesson', $3, $5, 1, false, 'CC BY-SA 4.0', 'Wikipedia contributors', $6::vector, $7, $8, $9, 'concept', $10)
         ON CONFLICT DO NOTHING RETURNING id`,
        [`${d.src.url}#primer-lesson-${encodeURIComponent(key)}`, key, d.t.name, d.lesson.what, o.goal.level, toVec(vecs[i]),
         clip(sentences(d.lesson.what)[0], 200), d.lesson.keyPoints, d.lesson.steps, JSON.stringify(body)],
      );
      // A parallel run wrote the same lesson first: use that one.
      const id = row?.id ?? (await q<{ id: string }>(`SELECT id FROM content_items WHERE type = 'lesson' AND external_id = $1`, [key]))[0]?.id;
      if (!id) continue;
      if (row && d.lesson.quiz) {
        const check = d.lesson.quiz;
        await q(`INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation) VALUES ($1, $2, $3, $4, $5)`,
          [id, check.question, check.choices, check.answerIndex, check.explanation ?? ""]);
      }
      await linkLessons([{ id, topic: d.t.name }]);
      if (row) written++;
    }
  }
  return written;
}
