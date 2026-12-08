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
const DIMS = ["structure", "specifics", "metrics", "relevance", "communication"] as const;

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
    "Design a URL shortener that handles 10,000 writes per second.",
    "Design the notification system for a social app.",
    "Design a rate limiter for a public API.",
    "Design a news feed. How do you rank and paginate it?",
    "Design a file upload service that handles very large files.",
    "Design a job queue with retries and at-least-once delivery.",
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

/** Questions from the profile's blueprint round matching this round type (its prep topics), else []. */
export async function blueprintQuestions(userId: string, roundType: MockRoundType): Promise<GoalQ[]> {
  const p = await getProfile(userId);
  if (!p) return [];
  const round = getBlueprint(p.roleFamily, p.level, p.region).rounds.find((r) => r.id === roundType || r.id.startsWith(roundType === "sales" ? "roleplay" : roundType.split("_")[0]));
  return (round?.prepTopics ?? []).map((t) => ({
    id: null, question: /^(tell|why|what|how|describe)\b/i.test(t) ? `${t.replace(/[.?]+$/, "")}?` : `Walk me through ${t.charAt(0).toLowerCase()}${t.slice(1)}, with an example from your own work.`,
  }));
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
  questions: z.number().int().min(3).max(6).default(5),
});
export const AnswerBody = z.object({ turn: z.number().int().min(0).max(5), answer: z.string().trim().min(1).max(8000), isFollowUp: z.boolean().default(false) });

const COLS = `id, goal_id AS "goalId", application_id AS "applicationId", round_type AS "roundType", status, turns, overall, created_at AS "createdAt"`;
type Row = Omit<MockSession, "createdAt"> & { createdAt: Date };
const toSession = (r: Row): MockSession => ({ ...r, createdAt: r.createdAt.toISOString() });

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
  const fromBlueprint = b.roundType === "behavioral" ? [] : await blueprintQuestions(userId, b.roundType);
  const turns = pickQuestions(b.roundType, b.questions, [...goalQs, ...fromBlueprint], stories).map(turnOf);
  const [row] = await q<Row>(
    `INSERT INTO mock_sessions (user_id, goal_id, application_id, round_type, turns) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [userId, goalId, b.applicationId ?? null, b.roundType, JSON.stringify(turns)]);
  return toSession(row);
}

export async function getMock(userId: string, id: string): Promise<MockSession | null> {
  const [row] = await q<Row>(`SELECT ${COLS} FROM mock_sessions WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toSession(row) : null;
}

export async function listMocks(userId: string, goalId: string | null): Promise<{ id: string; roundType: MockRoundType; total: number | null; createdAt: string }[]> {
  const rows = await q<{ id: string; roundType: MockRoundType; total: number | null; createdAt: Date }>(
    `SELECT id, round_type AS "roundType", (overall->>'total')::int AS total, created_at AS "createdAt" FROM mock_sessions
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

const ScoreSchema = z.object({
  structure: z.number(), specifics: z.number(), metrics: z.number(), relevance: z.number(), communication: z.number(),
  strengths: z.array(z.string()).optional(), improve: z.array(z.string()).optional(),
  betterAnswer: z.string().optional(), followUp: z.string().nullable().optional(),
});
const SYSTEM =
  "You are a fair, structured interviewer scoring a candidate's practice answer against a rubric. Respond only with JSON " +
  "matching the schema. Never invent facts about the candidate: the improved answer may only use their resume, stories and answer.";

export function scorePrompt(ctx: { roundType: MockRoundType; question: string; answer: string; background: string; allowFollowUp: boolean }): string {
  return (
    `[[MOCK_SCORE followUp=${ctx.allowFollowUp ? "yes" : "no"}]]\nRound: ${ctx.roundType}\nQuestion: ${ctx.question}\n` +
    `Answer:\n"""\n${ctx.answer.slice(0, 6000)}\n"""\nCandidate background (resume and stories):\n"""\n${ctx.background.slice(0, 6000)}\n"""\n` +
    `Score the answer 1-5 on each: structure (clear STAR or logical flow), specifics (concrete actions, the candidate's own ` +
    `role), metrics (measurable results), relevance (answers the question asked), communication (concise, clear). ` +
    `strengths: 1-3 short points. improve: 1-3 short, actionable points. betterAnswer: a stronger version of this answer ` +
    `in first person, under 180 words, using ONLY facts from the answer and the background; write "${PLACEHOLDER}" where a ` +
    `detail is missing instead of inventing one.` +
    (ctx.allowFollowUp ? ` followUp: ONE follow-up question probing what the answer left unanswered (e.g. the result, the ` +
      `candidate's own role, a number), or null if it fully answered.` : ` followUp: null.`)
  );
}

const clamp = (n: number) => Math.min(5, Math.max(1, Math.round(Number.isFinite(n) ? n : 1)));
export const totalOf = (r: Pick<Rubric, (typeof DIMS)[number]>) => Math.round(((DIMS.reduce((s, d) => s + r[d], 0) - 5) / 20) * 100);
const points = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.replace(/\s+/g, " ").trim().slice(0, 200)).filter((x) => x.length > 2))].slice(0, 3);

/** Pure: clamp scores, compute total, ground the better answer, keep a follow-up only when allowed. */
export function buildRubric(out: z.infer<typeof ScoreSchema>, reference: string, allowFollowUp: boolean): { rubric: Rubric; followUp: string | null; dropped: number } {
  const dims = Object.fromEntries(DIMS.map((d) => [d, clamp(out[d])])) as Pick<Rubric, (typeof DIMS)[number]>;
  const g = groundText(out.betterAnswer ?? "", reference);
  const betterAnswer = g.text.length >= 40 ? g.text.slice(0, 2000)
    : `Situation: ${PLACEHOLDER}. Task: ${PLACEHOLDER}. Action: what you did yourself, step by step. Result: ${PLACEHOLDER} (a number if you have one).`;
  const f = out.followUp?.replace(/\s+/g, " ").trim().slice(0, 300) ?? "";
  return {
    rubric: { ...dims, total: totalOf(dims), strengths: points(out.strengths), improve: points(out.improve), betterAnswer },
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
    const { output } = await llmObject(ScoreSchema, SYSTEM, scorePrompt({ roundType: s.roundType, question, answer, background, allowFollowUp: !job.is_follow_up }));
    const { rubric, followUp, dropped } = buildRubric(output, `${background}\n${answer}\n${question}`, !job.is_follow_up);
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

/** Pure: average every dimension (1 decimal) and total; the most frequent strengths / improve points (top 3). */
export function aggregate(rubrics: Rubric[]): Rubric | null {
  if (!rubrics.length) return null;
  const avg = (d: (typeof DIMS)[number]) => Math.round((rubrics.reduce((s, r) => s + r[d], 0) / rubrics.length) * 10) / 10;
  const top = (xs: string[]) => {
    const n = new Map<string, number>();
    for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([x]) => x);
  };
  return {
    ...(Object.fromEntries(DIMS.map((d) => [d, avg(d)])) as Pick<Rubric, (typeof DIMS)[number]>),
    total: Math.round(rubrics.reduce((s, r) => s + r.total, 0) / rubrics.length),
    strengths: top(rubrics.flatMap((r) => r.strengths)),
    improve: top(rubrics.flatMap((r) => r.improve)),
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
