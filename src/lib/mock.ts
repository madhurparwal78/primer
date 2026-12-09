import { z } from "zod";
import { pool, q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { getResume, resumeAllText } from "@/lib/resume";
import { groundText, PLACEHOLDER } from "@/lib/jobsearch/prep";
import { listStories, coverageOf } from "@/lib/stories";
import { getProfile } from "@/lib/profile";
import { getBlueprint } from "@/lib/blueprints";
import type { Competency, MockRoundType, MockSession, MockTurn, QuestionCategory, Rubric, Story } from "@/lib/types";

/** Rubric-scored mock interviews (text). The worker scores each answer; one follow-up per turn. PRIVATE per user. */
export const MOCK_DAILY_CAP = Number(process.env.MOCK_DAILY_CAP ?? 30);
export const SCORE_FAILED = "Couldn't score that answer right now. Send it again in a minute.";
export const ROUND_TYPES = ["behavioral", "technical", "system_design", "hr", "product", "sales", "case"] as const;
/** Rubric storage slots: every round's five dimensions are stored positionally in these keys; `dimensions` names them. */
const DIMS = ["structure", "specifics", "metrics", "relevance", "communication"] as const;
type Slots = Pick<Rubric, (typeof DIMS)[number]>;
type Dim = { key: string; label: string; guide: string };
const d = (key: string, label: string, guide: string): Dim => ({ key, label, guide });
const COMM = d("communication", "communication", "concise, clear, easy to follow");
const BEHAVIORAL_DIMS = [
  d("structure", "structure", "clear STAR or logical flow"), d("specifics", "specifics", "concrete actions, the candidate's own role"),
  d("metrics", "metrics", "measurable results"), d("relevance", "relevance", "answers the question asked"), COMM,
];
/** Per round type: five scored dimensions. Relevance to the question is always scored separately and gates the total. */
export const ROUND_DIMS: Record<MockRoundType, Dim[]> = {
  behavioral: BEHAVIORAL_DIMS,
  hr: BEHAVIORAL_DIMS,
  technical: [
    d("correctness", "correctness", "technically accurate, no misconceptions"), d("depth", "depth", "explains how and why it works, not just what"),
    d("tradeoffs", "tradeoffs", "names alternatives, limits and when to use which"), d("examples", "examples", "a concrete example, case or code-level illustration"), COMM,
  ],
  system_design: [
    d("requirements", "requirements", "clarifies functional and non-functional requirements and scale"),
    d("high_level_design", "high-level design", "sound components, APIs and data flow"),
    d("data_storage", "data & storage", "data model, storage choice, consistency"),
    d("scale_tradeoffs", "scale & trade-offs", "bottlenecks, caching, partitioning, failure handling and the trade-offs made"), COMM,
  ],
  product: [
    d("user_problem", "user & problem", "who the user is and which problem matters"), d("structure", "structure", "a clear, structured approach"),
    d("solutions", "solutions", "creative but grounded options, prioritised"), d("metrics", "metrics", "success metrics and how to measure them"), COMM,
  ],
  case: [
    d("structure", "structure", "a clear, MECE breakdown of the problem"), d("hypotheses", "hypotheses", "hypothesis-driven, asks for the right data"),
    d("analysis", "analysis", "sound numbers and estimation"), d("recommendation", "recommendation", "a clear, actionable answer"), COMM,
  ],
  sales: [
    d("discovery", "discovery", "asks about the buyer's needs before pitching"), d("value", "value", "ties the offer to the buyer's value"),
    d("objection_handling", "objection handling", "handles pushback honestly and calmly"), d("next_step", "next step", "closes on a clear next step"), COMM,
  ],
};
export const dimensionsOf = (roundType: MockRoundType) => ROUND_DIMS[roundType].map((x) => x.label);
/** Knowledge rounds are judged on the answer's merit, not on whether it comes from the candidate's own work. */
const KNOWLEDGE: MockRoundType[] = ["technical", "system_design", "product", "case"];
/** An off-topic answer (relevance 1-2) cannot score above this. */
export const OFF_TOPIC_MAX = 40;
/** ...and none of its dimensions above this. */
export const OFF_TOPIC_DIM_MAX = 2;

/** Interview-question categories that serve each round (others use the bank below). */
const ROUND_CATS: Partial<Record<MockRoundType, QuestionCategory[]>> = {
  behavioral: ["behavioral", "resume"], technical: ["technical"], system_design: ["system_design"], hr: ["role"],
};

export const COMPETENCY_QUESTIONS: Record<Competency, string> = {
  ownership: "Tell me about a time you took ownership of a problem nobody had asked you to solve.",
  leadership: "Tell me about a time you led a group toward a goal without formal authority.",
  conflict: "Tell me about a time you disagreed with a teammate or manager. What happened?",
  failure: "Tell me about a time you failed. What did you learn and change afterwards?",
  impact: "Tell me about the piece of work with the biggest measurable impact you have delivered.",
  ambiguity: "Tell me about a time you had to deliver with unclear requirements.",
  customer: "Tell me about a time you went out of your way for a customer or user.",
  collaboration: "Tell me about a time you had to work closely with another team to ship something.",
  learning: "Tell me about a time you had to learn something new quickly to get a job done.",
  influence: "Tell me about a time you changed someone's mind with data or a good argument.",
};

const BANK: Record<MockRoundType, string[]> = {
  behavioral: Object.values(COMPETENCY_QUESTIONS),
  technical: [
    "Walk me through the most technically difficult problem you have solved. What were the options?",
    "How do you debug a production issue you cannot reproduce locally?",
    "Explain a technology you use daily to someone new to it, including one trade-off.",
    "How do you decide when code is ready to ship? What do you test and why?",
    "Tell me about a performance problem you found and how you measured the fix.",
    "What happens, step by step, when a user loads a page of a web app you built?",
  ],
  system_design: [
    "Design a URL shortener like bit.ly.",
    "Design a rate limiter for a public API.",
    "Design a payment API with idempotent retries.",
    "Design a chat system like WhatsApp.",
    "Design a news feed. How do you rank and paginate it?",
    "Design the notification system for a social app.",
    "Design a file upload service that handles very large files.",
    "Design a job queue with retries and at-least-once delivery.",
    "Design a distributed cache.",
    "Design a ride-hailing service's driver matching.",
  ],
  hr: [
    "Tell me about yourself.",
    "Why do you want to leave your current role?",
    "Why do you want to join us?",
    "Where do you see yourself in a few years?",
    "What are your salary expectations and notice period?",
    "What is your biggest weakness, and what are you doing about it?",
  ],
  product: [
    "Pick a product you use daily. How would you improve it, and how would you measure success?",
    "Usage of a key feature dropped 20% last week. How do you investigate?",
    "How would you prioritise three competing feature requests with one team?",
    "Design a product for first-time job seekers. Who is the user and what do you build first?",
    "What metrics would you track for a ride-sharing app's driver side?",
    "Tell me about a product decision you made with incomplete data.",
  ],
  sales: [
    "Sell me this pen.",
    "Walk me through how you run a discovery call with a new prospect.",
    "A prospect says your product is too expensive. How do you respond?",
    "Tell me about a deal you lost. What would you do differently?",
    "How do you build and manage your pipeline each week?",
    "Tell me about your best quarter. What drove it?",
  ],
  case: [
    "A coffee chain's profits fell 15% this year while revenue grew. How would you find out why?",
    "Estimate the number of electric scooters in use in a large city.",
    "A client wants to enter a new country. How would you decide if they should?",
    "Should a mid-sized retailer launch its own delivery service?",
    "How would you price a new subscription product with no competitors?",
    "A hospital's waiting times doubled. Structure the problem.",
  ],
};

type GoalQ = { id: string | null; question: string };

/** Real concept questions per technical prep topic (matched by keyword); topics with no match are skipped. */
const TOPIC_QUESTIONS: [RegExp, string][] = [
  [/\boop\b|object.oriented/i, "Explain the four pillars of OOP. When would you choose composition over inheritance?"],
  [/\bdbms\b|normali[sz]/i, "What is database normalization, and when would you deliberately denormalize?"],
  [/window function/i, "What does a SQL window function do? How would you get each user's most recent order?"],
  [/\bsql\b|joins?\b|database/i, "What is the difference between an INNER JOIN and a LEFT JOIN? How does an index speed up a query, and what does it cost?"],
  [/operating system|\bos\b/i, "What is the difference between a process and a thread? What causes a deadlock, and how do you prevent one?"],
  [/network/i, "What happens, step by step, when you type a URL into a browser and press Enter?"],
  [/your projects?/i, "Pick a project on your resume and walk me through its architecture. What would you change if you rebuilt it?"],
  [/\bapis?\b|\brest\b/i, "How would you design a REST API for a paginated list of orders, including errors and versioning?"],
  [/hash/i, "How does a hash map work internally, and what happens on a collision?"],
  [/two pointers|arrays|strings/i, "How would you find two numbers in an array that add up to a target? Compare the brute-force and the optimal approach."],
  [/trees?|graphs?/i, "When would you use breadth-first search instead of depth-first search? Give a problem where the choice matters."],
  [/dynamic programming/i, "How do you recognise that a problem can be solved with dynamic programming? Walk through an example."],
  [/complexity/i, "Compare merge sort and quicksort: time and space complexity, and when quicksort degrades."],
  [/recursion|sorting/i, "Explain recursion with an example. When can it overflow the stack, and how would you avoid that?"],
  [/linked list|stacks?|queues?/i, "How would you implement a queue using two stacks? What does each operation cost?"],
  [/cach/i, "Where would you add a cache in a web application, and how do you handle invalidation?"],
  [/a\/b|experiment/i, "How would you design an A/B test for a new checkout button? How do you choose the sample size?"],
  [/probability|statistic/i, "Explain a p-value to a product manager. How is it commonly misused?"],
  [/machine learning/i, "Explain the bias-variance trade-off. How do you detect and fix overfitting?"],
  [/evaluation metric|model evaluation/i, "When would you use precision and recall instead of accuracy? Give an example."],
  [/pandas|python/i, "How do you handle missing values in a pandas DataFrame, and how do you choose the strategy?"],
  [/concurren|async/i, "What is the difference between concurrency and parallelism? How would you make an I/O-heavy task faster?"],
];
export const topicQuestion = (topic: string): string | null => TOPIC_QUESTIONS.find(([re]) => re.test(topic))?.[1] ?? null;

/** Technical rounds only: concept questions for the profile's blueprint prep topics (coding, fundamentals, stats...). */
export async function blueprintQuestions(userId: string, roundType: MockRoundType): Promise<GoalQ[]> {
  if (roundType !== "technical") return [];
  const p = await getProfile(userId);
  if (!p) return [];
  const topics = getBlueprint(p.roleFamily, p.level, p.region, p.roleTitle).rounds
    .filter((r) => r.id !== "system_design" && r.questionTypes.includes("technical")).flatMap((r) => r.prepTopics);
  return [...new Set(topics.map(topicQuestion).filter((x): x is string => !!x))].map((question) => ({ id: null, question }));
}

/** Pure: n questions, goal/application questions first; behavioral then fills from the least-covered competencies. */
export function pickQuestions(roundType: MockRoundType, n: number, goalQs: GoalQ[], stories: Pick<Story, "competencies">[]): { question: string; questionId: string | null }[] {
  const ranked = roundType === "behavioral"
    ? coverageOf(stories).competencies.map((c, i) => ({ ...c, i })).sort((a, b) => a.count - b.count || a.i - b.i).map((c) => COMPETENCY_QUESTIONS[c.name])
    : BANK[roundType];
  const out: { question: string; questionId: string | null }[] = [];
  const seen = new Set<string>();
  for (const x of [...goalQs.map((g) => ({ question: g.question, questionId: g.id })), ...ranked.map((question) => ({ question, questionId: null }))]) {
    const k = x.question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (out.length >= n || seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

const turnOf = (x: { question: string; questionId: string | null }): MockTurn => ({
  question: x.question, questionId: x.questionId, answer: null, score: null, followUp: null, followUpAnswer: null, followUpScore: null, scoring: false,
});

export const CreateBody = z.object({
  roundType: z.enum(ROUND_TYPES),
  goalId: z.guid().nullable().optional(),
  applicationId: z.guid().nullable().optional(),
  // 2-6 for system design (each prompt takes long), 3-6 otherwise; default 3 / 5.
  questions: z.number().int().min(2).max(6).optional(),
}).refine((b) => b.roundType === "system_design" || b.questions === undefined || b.questions >= 3, { path: ["questions"], message: "min 3" });
export const questionCount = (b: { roundType: MockRoundType; questions?: number }) => b.questions ?? (b.roundType === "system_design" ? 3 : 5);
export const AnswerBody = z.object({ turn: z.number().int().min(0).max(5), answer: z.string().trim().min(1).max(8000), isFollowUp: z.boolean().default(false) });

const COLS = `id, goal_id AS "goalId", application_id AS "applicationId", round_type AS "roundType", status, turns, overall, created_at AS "createdAt"`;
type Row = Omit<MockSession, "createdAt" | "dimensions"> & { createdAt: Date };
const toSession = (r: Row): MockSession => ({ ...r, dimensions: dimensionsOf(r.roundType), createdAt: r.createdAt.toISOString() });

export async function createMock(userId: string, b: z.infer<typeof CreateBody>): Promise<MockSession | "invalid_goal_id" | "invalid_application_id"> {
  let goalId = b.goalId ?? null;
  if (goalId && !(await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId])).length) return "invalid_goal_id";
  if (b.applicationId) {
    const [app] = await q<{ goal_id: string | null }>(`SELECT goal_id FROM applications WHERE id = $1 AND user_id = $2`, [b.applicationId, userId]);
    if (!app) return "invalid_application_id";
    goalId ??= app.goal_id;
  }
  const cats = ROUND_CATS[b.roundType];
  const goalQs = goalId && cats
    ? await q<GoalQ>(`SELECT id, question FROM interview_questions WHERE goal_id = $1 AND user_id = $2 AND category = ANY($3) ORDER BY ord`, [goalId, userId, cats])
    : [];
  const stories = b.roundType === "behavioral" ? await listStories(userId) : [];
  const fromBlueprint = await blueprintQuestions(userId, b.roundType);
  const turns = pickQuestions(b.roundType, questionCount(b), [...goalQs, ...fromBlueprint], stories).map(turnOf);
  const [row] = await q<Row>(
    `INSERT INTO mock_sessions (user_id, goal_id, application_id, round_type, turns) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [userId, goalId, b.applicationId ?? null, b.roundType, JSON.stringify(turns)]);
  return toSession(row);
}

export async function getMock(userId: string, id: string): Promise<MockSession | null> {
  const [row] = await q<Row>(`SELECT ${COLS} FROM mock_sessions WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toSession(row) : null;
}

/** History, newest first: every session (active ones have total null), so a just-finished mock shows immediately. */
export async function listMocks(userId: string, goalId: string | null): Promise<{ id: string; roundType: MockRoundType; status: MockSession["status"]; total: number | null; createdAt: string }[]> {
  const rows = await q<{ id: string; roundType: MockRoundType; status: MockSession["status"]; total: number | null; createdAt: Date }>(
    `SELECT id, round_type AS "roundType", status, (overall->>'total')::int AS total, created_at AS "createdAt" FROM mock_sessions
      WHERE user_id = $1 AND ($2::uuid IS NULL OR goal_id = $2) ORDER BY created_at DESC LIMIT 100`, [userId, goalId]);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

class Busy extends Error {}

/** Store an answer and queue its scoring (within MOCK_DAILY_CAP scored answers per 24 h). */
export async function submitAnswer(userId: string, id: string, b: z.infer<typeof AnswerBody>):
  Promise<{ id: string } | "not_found" | "done" | "bad_turn" | "no_follow_up" | "already_answered" | "busy" | "daily_limit"> {
  const s = await getMock(userId, id);
  if (!s) return "not_found";
  if (s.status === "done") return "done";
  const t = s.turns[b.turn];
  if (!t) return "bad_turn";
  if (b.isFollowUp && !t.followUp) return "no_follow_up";
  if (b.isFollowUp ? t.followUpScore : t.score) return "already_answered";
  const patch = b.isFollowUp ? { followUpAnswer: b.answer, scoring: true } : { answer: b.answer, scoring: true };
  try {
    return await cappedJob({
      // ponytail: cast because cappedJob's table union lives in jobs.ts (not B2's file); widen it there when convenient.
      userId, table: "mock_scorings" as "tailor_jobs", cap: MOCK_DAILY_CAP, queue: "mock-score", failMsg: SCORE_FAILED,
      insert: async (c) => {
        const { rowCount } = await c.query(
          `UPDATE mock_sessions SET turns = jsonb_set(turns, ARRAY[$3::text], ((turns->$3::int) - 'error') || $4::jsonb), updated_at = now()
            WHERE id = $1 AND user_id = $2 AND status = 'active' AND NOT EXISTS (
              -- ponytail: a scoring stuck > 15 min (worker lost) stops blocking the turn; no separate reaper needed
              SELECT 1 FROM mock_scorings WHERE session_id = $1 AND turn = $3::int AND status IN ('queued', 'running') AND updated_at > now() - interval '15 minutes')`,
          [id, userId, b.turn, JSON.stringify(patch)]);
        if (!rowCount) throw new Busy();
        return (await c.query<{ id: string }>(
          `INSERT INTO mock_scorings (user_id, session_id, turn, is_follow_up) VALUES ($1, $2, $3, $4) RETURNING id`, [userId, id, b.turn, b.isFollowUp])).rows[0].id;
      },
    });
  } catch (e) {
    if (e instanceof Busy) return "busy";
    await patchTurn(id, b.turn, { scoring: false, error: SCORE_FAILED }); // enqueue failed: let the user resend
    throw e;
  }
}

const patchTurn = (sessionId: string, turn: number, patch: Partial<MockTurn>) =>
  q(`UPDATE mock_sessions SET turns = jsonb_set(turns, ARRAY[$2::text], (turns->$2::int) || $3::jsonb), updated_at = now() WHERE id = $1`,
    [sessionId, turn, JSON.stringify(patch)]);

// --- Scoring (worker) ---

const Points = { strengths: z.array(z.string()).optional(), improve: z.array(z.string()).optional(), betterAnswer: z.string().optional(), followUp: z.string().nullable().optional() };
/** Per round: its five dimension keys + relevance (the gate) + feedback. */
export const scoreSchema = (roundType: MockRoundType) => z.object({
  ...Object.fromEntries(ROUND_DIMS[roundType].map((x) => [x.key, z.number()])), relevance: z.number(), ...Points,
}) as unknown as z.ZodType<ScoreOut>;
export type ScoreOut = Record<string, number | string | string[] | null | undefined> & { relevance: number; strengths?: string[]; improve?: string[]; betterAnswer?: string; followUp?: string | null };
const SYSTEM =
  "You are a fair, structured interviewer scoring a candidate's practice answer against a rubric. Respond only with JSON " +
  "matching the schema. Never invent facts about the candidate: anything about their own experience may only use their resume, stories and answer.";

export function scorePrompt(ctx: { roundType: MockRoundType; question: string; answer: string; background: string; allowFollowUp: boolean }): string {
  const dims = ROUND_DIMS[ctx.roundType];
  const knowledge = KNOWLEDGE.includes(ctx.roundType);
  return (
    `[[MOCK_SCORE followUp=${ctx.allowFollowUp ? "yes" : "no"} dims=${dims.map((x) => x.key).join(",")}]]\nRound: ${ctx.roundType}\nQuestion: ${ctx.question}\n` +
    `Answer:\n"""\n${ctx.answer.slice(0, 6000)}\n"""\nCandidate background (resume and stories):\n"""\n${ctx.background.slice(0, 6000)}\n"""\n` +
    `Score the answer 1-5 on each: ${dims.map((x) => `${x.key} (${x.guide})`).join(", ")}. ` +
    `Also score relevance 1-5: does it answer THIS question? 1 = off-topic or answers a different question; an off-topic answer ` +
    `scores low however good it is otherwise. Judge EVERY dimension (correctness included) relative to THIS question: content ` +
    `that is true but does not address what was asked is not correct, deep or well-exampled for this question and scores 1-2. ` +
    (knowledge ? `This is a ${ctx.roundType.replace("_", " ")} round: judge the answer on its merit; do NOT mark it down for not ` +
      `coming from the candidate's own work. ` : "") +
    `strengths: 1-3 short points. improve: 1-3 short, actionable points. betterAnswer: a stronger version of this answer ` +
    (knowledge ? `(a model answer, under 220 words); any sentence about the candidate's own experience may use ONLY facts from the ` +
      `answer and the background` : `in first person, under 180 words, using ONLY facts from the answer and the background`) +
    `; write "${PLACEHOLDER}" where a personal detail is missing instead of inventing one.` +
    (ctx.allowFollowUp ? ` followUp: ONE follow-up question probing what the answer left unanswered (e.g. ${knowledge ? "a trade-off, a failure mode, scale" : "the result, the candidate's own role, a number"}), or null if it fully answered.` : ` followUp: null.`)
  );
}

const clamp = (n: unknown) => Math.min(5, Math.max(1, Math.round(typeof n === "number" && Number.isFinite(n) ? n : 1)));
export const totalOf = (r: Slots) => Math.round(((DIMS.reduce((s, d) => s + r[d], 0) - 5) / 20) * 100);
const points = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.replace(/\s+/g, " ").trim().slice(0, 200)).filter((x) => x.length > 2))].slice(0, 3);
const FIRST_PERSON = /\b(I|I'm|I've|I'd|my|me|we|our|us)\b/;

/** Knowledge rounds: only first-person sentences (claims about the candidate) must be grounded; explanations may add terms. */
function groundPersonal(text: string, reference: string): { text: string; dropped: number } {
  let dropped = 0;
  const kept = text.split(/(?<=[.!?])\s+/).filter((sen) => {
    if (!FIRST_PERSON.test(sen)) return true;
    const g = groundText(sen, reference);
    dropped += g.dropped;
    return !!g.text;
  });
  return { text: kept.join(" ").trim(), dropped };
}

/** Pure: clamp scores into the five slots, compute total (gated by relevance), ground the better answer, keep a follow-up only when allowed. */
export function buildRubric(out: ScoreOut, reference: string, allowFollowUp: boolean, roundType: MockRoundType = "behavioral"): { rubric: Rubric; followUp: string | null; dropped: number } {
  const dims = ROUND_DIMS[roundType];
  const relevance = clamp(out.relevance);
  const offTopic = relevance <= 2;
  // Off-topic gates EVERY dimension: true-but-unrelated content (fraud metrics for a SQL JOIN question) is not "correct".
  const slots = Object.fromEntries(DIMS.map((k, i) => [k, Math.min(offTopic ? OFF_TOPIC_DIM_MAX : 5, clamp(out[dims[i].key]))])) as Slots;
  const g = KNOWLEDGE.includes(roundType) ? groundPersonal(out.betterAnswer ?? "", reference) : groundText(out.betterAnswer ?? "", reference);
  const betterAnswer = g.text.length >= 40 ? g.text.slice(0, 2000)
    : KNOWLEDGE.includes(roundType) ? `Restate the question, then cover ${dims.slice(0, 4).map((x) => x.label).join(", ")} in that order, with one concrete example.`
    : `Situation: ${PLACEHOLDER}. Task: ${PLACEHOLDER}. Action: what you did yourself, step by step. Result: ${PLACEHOLDER} (a number if you have one).`;
  const f = out.followUp?.replace(/\s+/g, " ").trim().slice(0, 300) ?? "";
  const improve = points(out.improve);
  if (offTopic && !improve.some((x) => /question|topic|relevan/i.test(x))) improve.unshift("Answer the question that was asked: this answer is about something else.");
  return {
    rubric: {
      ...slots, total: offTopic ? Math.min(OFF_TOPIC_MAX, totalOf(slots)) : totalOf(slots), dimensions: dims.map((x) => x.label),
      ...(offTopic ? { offTopic: true } : {}), strengths: points(out.strengths), improve: improve.slice(0, 3), betterAnswer,
    },
    followUp: allowFollowUp && f.length > 10 ? f : null,
    dropped: g.dropped,
  };
}

const storyText = (s: Story) => [s.title, s.situation, s.task, s.action, s.result, ...s.metrics].join("\n");

/** Worker job: score one answer; a primary answer may get a follow-up; primary scores feed topic mastery. */
export async function runMockScore(id: string): Promise<void> {
  const [job] = await q<{ user_id: string; session_id: string; turn: number; is_follow_up: boolean }>(
    `UPDATE mock_scorings SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING user_id, session_id, turn, is_follow_up`, [id]);
  if (!job) return;
  try {
    const s = await getMock(job.user_id, job.session_id);
    const t = s?.turns[job.turn];
    const answer = job.is_follow_up ? t?.followUpAnswer : t?.answer;
    if (!s || !t || !answer) throw new Error("session or answer gone");
    const question = job.is_follow_up ? t.followUp! : t.question;
    const [{ resume }, stories] = await Promise.all([getResume(job.user_id), listStories(job.user_id)]);
    const background = [resume ? resumeAllText(resume) : "", ...stories.map(storyText)].join("\n").trim();
    const { output } = await llmObject(scoreSchema(s.roundType), SYSTEM, scorePrompt({ roundType: s.roundType, question, answer, background, allowFollowUp: !job.is_follow_up }));
    const { rubric, followUp, dropped } = buildRubric(output, `${background}\n${answer}\n${question}`, !job.is_follow_up, s.roundType);
    await patchTurn(s.id, job.turn, job.is_follow_up ? { followUpScore: rubric, scoring: false } : { score: rubric, followUp, scoring: false });
    if (!job.is_follow_up && t.questionId && s.goalId) {
      await q(
        `INSERT INTO interactions (user_id, goal_id, question_id, kind) SELECT $1, $2, $3, $4
          WHERE EXISTS (SELECT 1 FROM interview_questions WHERE id = $3 AND user_id = $1)`,
        [job.user_id, s.goalId, t.questionId, rubric.total >= 70 ? "confident" : "practice_again"]);
    }
    console.log(`[mock] ${id}: total ${rubric.total}, follow-up ${followUp ? "yes" : "no"}, dropped ${dropped} ungrounded sentences`);
    await q(`UPDATE mock_scorings SET status = 'ready', updated_at = now() WHERE id = $1`, [id]);
  } catch (e) {
    console.error(`[mock] ${id} failed:`, e);
    await patchTurn(job.session_id, job.turn, { scoring: false, error: SCORE_FAILED }).catch(() => {});
    await q(`UPDATE mock_scorings SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [id, SCORE_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}

const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const wordSet = (x: string) => new Set(norm(x).split(" ").filter((w) => w.length > 2));
/** Same point in other words: most of the shorter one's words appear in the other. */
function samePoint(a: string, b: string): boolean {
  const [x, y] = [wordSet(a), wordSet(b)].sort((p, q) => p.size - q.size);
  return !!x.size && [...x].filter((w) => y.has(w)).length / x.size >= 0.7;
}

/**
 * Pure: top n points across answers. Near-duplicates merge (their weights add); weight(rubric) ranks them (low scores
 * first for improvements); the first pass takes at most one point per answer so the summary is not a copy of one turn.
 */
export function topPoints(rubrics: Rubric[], pick: (r: Rubric) => string[], weight: (r: Rubric) => number, n = 3): string[] {
  const groups: { text: string; w: number; turns: Set<number> }[] = [];
  rubrics.forEach((r, i) => pick(r).forEach((text) => {
    const g = groups.find((x) => samePoint(x.text, text));
    if (g) { g.w += weight(r); g.turns.add(i); } else groups.push({ text, w: weight(r), turns: new Set([i]) });
  }));
  groups.sort((a, b) => b.w - a.w);
  const out: typeof groups = [];
  const usedTurns = new Set<number>();
  for (const g of groups) {
    if (out.length < n && ![...g.turns].some((t) => usedTurns.has(t))) { out.push(g); g.turns.forEach((t) => usedTurns.add(t)); }
  }
  for (const g of groups) if (out.length < n && !out.includes(g)) out.push(g);
  return out.map((g) => g.text);
}

/** Pure: average every dimension (1 decimal) and total; strengths weighted by high scores, improvements by low ones. */
export function aggregate(rubrics: Rubric[]): Rubric | null {
  if (!rubrics.length) return null;
  const avg = (d: (typeof DIMS)[number]) => Math.round((rubrics.reduce((s, r) => s + r[d], 0) / rubrics.length) * 10) / 10;
  return {
    ...(Object.fromEntries(DIMS.map((d) => [d, avg(d)])) as Slots),
    total: Math.round(rubrics.reduce((s, r) => s + r.total, 0) / rubrics.length),
    ...(rubrics[0].dimensions ? { dimensions: rubrics[0].dimensions } : {}),
    strengths: topPoints(rubrics, (r) => r.strengths, (r) => 0.1 + r.total / 100),
    improve: topPoints(rubrics, (r) => r.improve, (r) => 0.1 + (100 - r.total) / 100),
    betterAnswer: "",
  };
}

/** Close the session with the aggregated rubric (no LLM). Idempotent once done. */
export async function finishMock(userId: string, id: string): Promise<MockSession | "not_found" | "nothing_scored"> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows: [row] } = await c.query<Row>(`SELECT ${COLS} FROM mock_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
    if (!row || row.status === "done") {
      await c.query("ROLLBACK");
      return row ? toSession(row) : "not_found";
    }
    const overall = aggregate(row.turns.flatMap((t) => [t.score, t.followUpScore]).filter((r): r is Rubric => !!r));
    if (!overall) {
      await c.query("ROLLBACK");
      return "nothing_scored";
    }
    const { rows: [done] } = await c.query<Row>(
      `UPDATE mock_sessions SET status = 'done', overall = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, JSON.stringify(overall)]);
    await c.query("COMMIT");
    return toSession(done);
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
