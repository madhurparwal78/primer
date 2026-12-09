import { z } from "zod";
import { pool, q } from "@/lib/db";
import { masteryOf, topicActivity } from "@/lib/feed";
import { generateAptitude } from "@/lib/aptitude";
import { getBlueprint, inferProfile } from "@/lib/blueprints";
import { getProfile } from "@/lib/profile";
import type { SelfRating, TestAttempt, TestAttemptSummary, TestKind, TestQuestion } from "@/lib/types";

/** Stored question: the public TestQuestion plus what grading needs (never sent). */
export type StoredQuestion = TestQuestion & { itemId?: string };

export const CreateTestBody = z.object({
  goalId: z.guid(),
  kind: z.enum(["topic", "interview", "mixed", "aptitude"]),
  count: z.number().int().min(5).max(30),
  durationMin: z.number().int().min(5).max(120),
});
export const CREATE_FIELDS = {
  goalId: "Pick one of your goals.",
  kind: "Pick a test kind: topic, interview, mixed or aptitude.",
  count: "Pick between 5 and 30 questions.",
  durationMin: "Pick between 5 and 120 minutes.",
};
export const SubmitBody = z.object({
  answers: z.array(z.object({
    questionId: z.string().max(64),
    choiceIndex: z.number().int().min(0).max(10).optional(),
    selfRating: z.enum(["got_it", "partly", "missed"]).optional(),
  })).max(60),
});

const MIN_QUESTIONS = 5;
const GRACE_MS = 5_000; // a client auto-submitting at 0:00 isn't "late"

/**
 * Balanced draw: topics ordered weakest mastery first, then round-robin one question per topic until `count`.
 * Within a topic the pool order is shuffled by `rng`. Pure.
 */
export function pickQuestions<T extends { topic: string }>(pool: T[], mastery: Record<string, number>, count: number, rng = Math.random): T[] {
  const byTopic = new Map<string, T[]>();
  for (const x of pool) byTopic.set(x.topic, [...(byTopic.get(x.topic) ?? []), x]);
  for (const xs of byTopic.values()) {
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [xs[i], xs[j]] = [xs[j], xs[i]];
    }
  }
  const topics = [...byTopic.keys()].sort((a, b) => (mastery[a] ?? 0) - (mastery[b] ?? 0) || a.localeCompare(b));
  const out: T[] = [];
  for (let r = 0; out.length < count && topics.some((t) => byTopic.get(t)!.length > r); r++) {
    for (const t of topics) if (out.length < count && byTopic.get(t)![r]) out.push(byTopic.get(t)![r]);
  }
  return out;
}

const RATING_CREDIT: Record<SelfRating, number> = { got_it: 1, partly: 0.5, missed: 0 };

/** Grade every question (unanswered = 0) → per-question credit, score 0-100, per-topic correct (credit sum)/total. Pure. */
export function grade(questions: StoredQuestion[], answers: z.infer<typeof SubmitBody>["answers"]) {
  const byId = new Map(answers.map((a) => [a.questionId, a]));
  const graded = questions.map((qn) => {
    const a = byId.get(qn.id);
    if (qn.type === "mcq") {
      const choiceIndex = a?.choiceIndex ?? null;
      return { ...qn, choiceIndex, credit: choiceIndex !== null && choiceIndex === qn.answerIndex ? 1 : 0 };
    }
    const selfRating = a?.selfRating ?? null;
    return { ...qn, selfRating, credit: selfRating ? RATING_CREDIT[selfRating] : 0 };
  });
  const perTopic = [...new Set(graded.map((g) => g.topic))].map((topic) => {
    const xs = graded.filter((g) => g.topic === topic);
    return { topic, correct: xs.reduce((n, g) => n + g.credit, 0), total: xs.length };
  });
  const score = graded.length ? Math.round((100 * graded.reduce((n, g) => n + g.credit, 0)) / graded.length) : 0;
  return { graded, perTopic, score };
}

/** Public view: answers/explanations/outlines (and the item link) only once submitted. */
export function publicQuestions(qs: StoredQuestion[], submitted: boolean): TestQuestion[] {
  return qs.map((x) => {
    const { id, type, prompt, choices, topic, source } = x;
    const base: TestQuestion = { id, type, prompt, ...(choices ? { choices } : {}), topic, source };
    if (!submitted) return base;
    return type === "mcq"
      ? { ...base, answerIndex: x.answerIndex, explanation: x.explanation ?? "", choiceIndex: x.choiceIndex ?? null, credit: x.credit ?? 0 }
      : { ...base, outline: x.outline ?? [], selfRating: x.selfRating ?? null, credit: x.credit ?? 0 };
  });
}

type Row = {
  id: string; goalId: string; kind: TestKind; title: string; questions: StoredQuestion[]; durationSec: number;
  startedAt: Date; submittedAt: Date | null; score: number | null; perTopic: TestAttempt["perTopic"]; overtime: boolean;
};
const COLS = `id, goal_id AS "goalId", kind, title, questions, duration_sec AS "durationSec", started_at AS "startedAt",
  submitted_at AS "submittedAt", score, per_topic AS "perTopic", overtime`;
const toAttempt = (r: Row): TestAttempt => ({
  ...r, startedAt: r.startedAt.toISOString(), submittedAt: r.submittedAt?.toISOString() ?? null,
  score: r.score === null ? null : Math.round(r.score), questions: publicQuestions(r.questions, !!r.submittedAt),
});

const KIND_LABEL: Record<TestKind, string> = { topic: "Topic test", interview: "Interview practice", mixed: "Mixed test", aptitude: "Aptitude test" };
const APTITUDE_PER_TOPIC = 15;

/** Aptitude questions (deterministic, answers computed): an aptitude test, or topic/mixed tests whose blueprint has an aptitude round. */
async function aptitudePool(userId: string, goal: { kind: string; title: string; level: "beginner" | "intermediate" | "advanced"; context: string | null; resume_text: string | null },
  kind: TestKind, count: number, rng: () => number): Promise<StoredQuestion[]> {
  if (kind === "interview") return [];
  if (kind !== "aptitude") {
    if (goal.kind === "learn") return [];
    const p = (await getProfile(userId)) ?? inferProfile(goal.context ?? goal.resume_text ?? goal.title, goal.level);
    if (!getBlueprint(p.roleFamily, p.level, p.region).rounds.some((r) => r.id === "aptitude")) return [];
  }
  const seed = Math.floor(rng() * 2 ** 31);
  const n = kind === "aptitude" ? count : APTITUDE_PER_TOPIC;
  return [...generateAptitude(seed, n, "quant"), ...generateAptitude(seed + 1, n, "logical")]
    .map((a): StoredQuestion => ({
      id: a.id, type: "mcq", prompt: a.prompt, choices: a.choices, topic: a.topic, source: "aptitude", answerIndex: a.answerIndex, explanation: a.explanation,
    }));
}

/** Draw and store a test. "not_found" (not the caller's goal) or {available} when fewer than 5 questions exist. */
export async function createTest(userId: string, input: z.infer<typeof CreateTestBody>, rng = Math.random): Promise<TestAttempt | "not_found" | { available: number }> {
  const [goal] = await q<{ title: string; kind: string; level: "beginner" | "intermediate" | "advanced"; context: string | null; resume_text: string | null }>(
    `SELECT title, kind, level, context, resume_text FROM goals WHERE id = $1 AND user_id = $2`, [input.goalId, userId]);
  if (!goal) return "not_found";
  const wantMcq = input.kind === "topic" || input.kind === "mixed";
  const wantOpen = (input.kind === "interview" || input.kind === "mixed") && goal.kind !== "learn";
  const [mcqs, opens, activity] = await Promise.all([
    wantMcq ? q<{ id: string; itemId: string; prompt: string; choices: string[]; answerIndex: number; explanation: string; topic: string; generated: boolean }>(
      `SELECT qq.id, qq.item_id AS "itemId", qq.question AS prompt, qq.choices, qq.answer_index AS "answerIndex", qq.explanation,
              coalesce(gi.topic, ci.topic, 'General') AS topic, qq.generated
         FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id AND gi.goal_id = $1 JOIN content_items ci ON ci.id = qq.item_id
        WHERE qq.answer_index < cardinality(qq.choices) AND ci.hidden_at IS NULL`, [input.goalId]) : [],
    wantOpen ? q<{ id: string; prompt: string; topic: string; outline: string[] }>(
      `SELECT id, question AS prompt, topic, answer_outline AS outline FROM interview_questions WHERE goal_id = $1 AND user_id = $2`,
      [input.goalId, userId]) : [],
    topicActivity(input.goalId),
  ]);
  const aptitude = await aptitudePool(userId, goal, input.kind, input.count, rng);
  const pool: StoredQuestion[] = [
    ...mcqs.map((m): StoredQuestion => ({
      id: m.id, type: "mcq", prompt: m.prompt, choices: m.choices, topic: m.topic, source: m.generated ? "generated" : "quiz",
      answerIndex: m.answerIndex, explanation: m.explanation, itemId: m.itemId,
    })),
    ...opens.map((o): StoredQuestion => ({ id: o.id, type: "open", prompt: o.prompt, topic: o.topic, source: "interview", outline: o.outline })),
    ...aptitude,
  ];
  if (pool.length < MIN_QUESTIONS) return { available: pool.length };
  const mastery = Object.fromEntries(activity.map((a) => [a.topic, masteryOf(a)]));
  const questions = pickQuestions(pool, mastery, input.count, rng);
  const [row] = await q<Row>(
    `INSERT INTO test_attempts (user_id, goal_id, kind, title, questions, duration_sec) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
    [userId, input.goalId, input.kind, `${KIND_LABEL[input.kind]}: ${goal.title}`.slice(0, 200), JSON.stringify(questions), input.durationMin * 60],
  );
  return toAttempt(row);
}

export async function getTest(userId: string, id: string): Promise<TestAttempt | null> {
  const [row] = await q<Row>(`SELECT ${COLS} FROM test_attempts WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toAttempt(row) : null;
}

export async function listTests(userId: string, goalId?: string): Promise<TestAttemptSummary[]> {
  const rows = await q<Omit<Row, "questions"> & { questionCount: number }>(
    `SELECT id, goal_id AS "goalId", kind, title, jsonb_array_length(questions) AS "questionCount", duration_sec AS "durationSec",
            started_at AS "startedAt", submitted_at AS "submittedAt", score, per_topic AS "perTopic", overtime
       FROM test_attempts WHERE user_id = $1 AND ($2::uuid IS NULL OR goal_id = $2) ORDER BY started_at DESC LIMIT 100`,
    [userId, goalId ?? null],
  );
  return rows.map((r) => ({ ...r, startedAt: r.startedAt.toISOString(), submittedAt: r.submittedAt?.toISOString() ?? null, score: r.score === null ? null : Math.round(r.score) }));
}

/**
 * Grade and close a test (once: "already_submitted" after). Answers feed mastery: MCQs as quiz_correct/quiz_wrong on
 * their item, open questions as confident (got_it) / practice_again (partly, missed). Unanswered questions record nothing.
 */
export async function submitTest(userId: string, id: string, answers: z.infer<typeof SubmitBody>["answers"]): Promise<TestAttempt | "not_found" | "already_submitted"> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows: [row] } = await c.query<Row>(`SELECT ${COLS} FROM test_attempts WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
    if (!row || row.submittedAt) {
      await c.query("ROLLBACK");
      return row ? "already_submitted" : "not_found";
    }
    const { graded, perTopic, score } = grade(row.questions, answers);
    const overtime = Date.now() > row.startedAt.getTime() + row.durationSec * 1000 + GRACE_MS;
    const { rows: [done] } = await c.query<Row>(
      `UPDATE test_attempts SET submitted_at = now(), questions = $2, score = $3, per_topic = $4, overtime = $5 WHERE id = $1 RETURNING ${COLS}`,
      [id, JSON.stringify(graded), score, JSON.stringify(perTopic), overtime],
    );
    const mcq = graded.filter((g) => g.type === "mcq" && g.choiceIndex !== null && g.itemId);
    const open = graded.filter((g) => g.type === "open" && g.selfRating);
    await c.query(
      `INSERT INTO interactions (user_id, goal_id, item_id, quiz_id, question_id, kind)
       SELECT $1, $2, u.item_id, u.quiz_id, u.question_id, u.kind
         FROM unnest($3::uuid[], $4::uuid[], $5::uuid[], $6::text[]) AS u(item_id, quiz_id, question_id, kind)
        WHERE (u.quiz_id IS NULL OR EXISTS (SELECT 1 FROM quiz_questions x WHERE x.id = u.quiz_id))
          AND (u.question_id IS NULL OR EXISTS (SELECT 1 FROM interview_questions x WHERE x.id = u.question_id))`,
      [
        userId, row.goalId,
        [...mcq.map((g) => g.itemId), ...open.map(() => null)],
        [...mcq.map((g) => g.id), ...open.map(() => null)],
        [...mcq.map(() => null), ...open.map((g) => g.id)],
        [...mcq.map((g) => (g.credit ? "quiz_correct" : "quiz_wrong")), ...open.map((g) => (g.selfRating === "got_it" ? "confident" : "practice_again"))],
      ],
    );
    await c.query("COMMIT");
    return toAttempt(done);
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
