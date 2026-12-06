import { z } from "zod";
import { q } from "@/lib/db";
import { introducedTerms, keywords } from "@/lib/resume";
import type { InterviewQuestion, Level, QuestionCategory, StoredTopic } from "@/lib/types";

export const CATEGORIES: QuestionCategory[] = ["technical", "system_design", "behavioral", "resume", "role"];
const MIN_QUESTIONS = 8;
const MAX_QUESTIONS = 25;

export const QuestionsSchema = z.object({
  questions: z.array(z.object({
    category: z.string().optional(),
    topic: z.string().optional(),
    question: z.string(),
    lookingFor: z.array(z.string()).optional(),
    answerOutline: z.array(z.string()).optional(),
    followUps: z.array(z.string()).optional(),
    difficulty: z.string().optional(),
    sources: z.array(z.number()).optional(),
  })),
});
type RawQuestion = z.infer<typeof QuestionsSchema>["questions"][number];
export type Draft = Omit<InterviewQuestion, "id">;
export type SourceRef = { title: string; url: string; topic: string | null };

/** Mid/senior role or a JD about architecture/scale ⇒ system design questions. */
export const needsSystemDesign = (level: Level, job: string | null) =>
  level === "advanced" || /\b(senior|staff|principal|lead|architect\w*|scal\w*|distributed|system design|high[- ]traffic|microservices?)\b/i.test(job ?? "");

export function requiredCategories(level: Level, job: string | null, resume: string | null): QuestionCategory[] {
  return CATEGORIES.filter((c) => c === "technical" || c === "behavioral" || c === "role" || (c === "resume" && !!resume?.trim()) ||
    (c === "system_design" && needsSystemDesign(level, job)));
}

const FIXED_TOPIC: Partial<Record<QuestionCategory, string>> = { behavioral: "Behavioral", resume: "Your resume", role: "Role and company", system_design: "System design" };
const isPractice = (t: string) => /interview/i.test(t);

function normCategory(c: string | undefined, fallback: QuestionCategory): QuestionCategory {
  const s = (c ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  if (s.includes("system") || s.includes("design")) return "system_design";
  if (s.startsWith("behav")) return "behavioral";
  if (s.includes("resume") || s.includes("experience") || s.includes("cv")) return "resume";
  if (s.includes("role") || s.includes("company") || s.includes("culture")) return "role";
  if (s.includes("tech") || s.includes("coding")) return "technical";
  return fallback;
}

const clean = (xs: string[] | undefined, n: number, max = 220) =>
  [...new Set((xs ?? []).map((x) => x.replace(/\s+/g, " ").replace(/^[-•*\d.)\s]+/, "").trim()).filter((x) => x.length > 2))].slice(0, n).map((x) => x.slice(0, max));

const STORY = (about: string) => `Prepare a story about ${about.replace(/[.?]+$/, "").toLowerCase()}: the situation, your task, what you did and the result.`;

/** Behavioral/resume outlines may only use what the resume says: bullets that add numbers/names it lacks are dropped. */
export function groundOutline(outline: string[], resume: string | null, about: string): string[] {
  const kept = resume?.trim() ? outline.filter((b) => !introducedTerms(b, resume).length) : [];
  return kept.length ? kept : [STORY(about)];
}

/** Model output → clean drafts: categories/topics normalized, sources by index, grounded stories, deduped. */
export function normalizeQuestions(raw: RawQuestion[], ctx: {
  topics: Pick<StoredTopic, "name">[]; resume: string | null; sources: SourceRef[]; level: Level; fallback: QuestionCategory; allowed: QuestionCategory[];
}): Draft[] {
  const names = ctx.topics.map((t) => t.name).filter((n) => !isPractice(n));
  const out: Draft[] = [];
  for (const r of raw) {
    const question = r.question.replace(/\s+/g, " ").trim().slice(0, 300);
    if (question.length < 10) continue;
    const category = normCategory(r.category, ctx.fallback);
    if (!ctx.allowed.includes(category)) continue;
    const named = names.find((n) => n.toLowerCase() === r.topic?.trim().toLowerCase());
    const byWords = names.find((n) => n.toLowerCase().split(/\W+/).some((w) => w.length > 2 && question.toLowerCase().includes(w)));
    const topic = category === "technical" ? named ?? byWords ?? names[0] ?? "Technical" : FIXED_TOPIC[category]!;
    const story = category === "behavioral" || category === "resume";
    const outline = clean(r.answerOutline, 6);
    out.push({
      category, topic, question,
      lookingFor: clean(r.lookingFor, 4).length ? clean(r.lookingFor, 4) : ["A clear, structured answer", "Concrete examples", "Awareness of trade-offs"],
      answerOutline: story ? groundOutline(outline, ctx.resume, question) : outline.length ? outline : ["State the core idea", "Walk through how it works", "Give an example", "Name a trade-off"],
      followUps: clean(r.followUps, 3),
      difficulty: (["beginner", "intermediate", "advanced"] as const).find((l) => l === r.difficulty?.toLowerCase()) ?? ctx.level,
      // Only sources about the question's own topic, or interview banks: small models cite unrelated indexes.
      sources: [...new Set(r.sources ?? [])].map((i) => ctx.sources[i])
        .filter((s) => s && (s.topic === topic || /interview/i.test(`${s.title} ${s.topic ?? ""}`)))
        .slice(0, 3).map(({ title, url }) => ({ title, url })),
    });
  }
  return out;
}

/** Resume lines worth asking about (bullets and sentences, verbatim); skill lists ("Go, Python, …") are not stories. */
const resumeLines = (resume: string) =>
  resume.split(/\n|(?<=\.)\s+/).map((l) => l.replace(/^[-•*\s]+/, "").trim())
    .filter((l) => l.length >= 25 && l.length <= 220 && /[a-z]/.test(l) && (l.match(/,/g)?.length ?? 0) < 3);

/** Deterministic questions for a category the model skipped (or when the budget is gone). Never invents experience. */
export function fallbackQuestions(category: QuestionCategory, ctx: { topics: Pick<StoredTopic, "name">[]; resume: string | null; job: string | null; level: Level; sources: SourceRef[] }): Draft[] {
  const names = ctx.topics.map((t) => t.name).filter((n) => !isPractice(n));
  const base = { followUps: [] as string[], difficulty: ctx.level, sources: [] as Draft["sources"] };
  const srcFor = (t: string) => ctx.sources.filter((s) => s.topic === t).slice(0, 2).map(({ title, url }) => ({ title, url }));
  switch (category) {
    case "technical":
      // Plan topics first, then the job's (or resume's) top keywords, so a short plan still yields enough questions.
      return [...new Map([...names, ...keywords(ctx.job ?? ctx.resume ?? "", 8, 0)].map((t) => [t.toLowerCase(), t])).values()].slice(0, 5).map((t) => ({
        ...base, category, topic: names.includes(t) ? t : names[0] ?? "Technical",
        question: `Explain ${t} and how you would use it in this role.`,
        lookingFor: [`Accurate understanding of ${t}`, "Trade-offs and when not to use it", "A concrete example"],
        answerOutline: [`Define ${t} in one or two sentences`, "Explain how it works at a high level", "Give an example from a project you did", "Name one pitfall and how you avoid it"],
        followUps: [`What goes wrong with ${t} in production, and how do you notice?`], sources: srcFor(t),
      }));
    case "system_design": {
      const focus = names.slice(0, 2).join(" and ") || "this role's main workload";
      return [{
        ...base, category, topic: FIXED_TOPIC.system_design!,
        question: `Design a service for ${focus}. How would it handle ten times the traffic?`,
        lookingFor: ["Clarifying requirements before designing", "Clear components and data flow", "Reasoned storage and scaling choices", "Failure modes and monitoring"],
        answerOutline: ["Clarify users, scale and latency targets", "Sketch the main components and the data flow", "Choose storage and justify it", "Find the bottleneck and scale it (caching, sharding, queues)", "Cover failures, retries and monitoring"],
        followUps: ["Where is the single point of failure?", "How do you roll out a schema change safely?"],
      }];
    }
    case "behavioral":
      return [
        ["Tell me about a time you disagreed with a teammate. How did you resolve it?", "a disagreement you resolved with a teammate"],
        ["Tell me about a project that went wrong. What did you learn?", "a project that went wrong and what you changed afterwards"],
      ].map(([question, about]) => ({
        ...base, category, topic: FIXED_TOPIC.behavioral!, question,
        lookingFor: ["A specific situation, not a general habit", "Your own actions and reasoning", "A result and what you learned"],
        answerOutline: [STORY(about)],
      }));
    case "resume": {
      const lines = resumeLines(ctx.resume ?? "").slice(0, 3);
      return [{
        ...base, category, topic: FIXED_TOPIC.resume!,
        question: "Walk me through the piece of work on your resume you are proudest of.",
        lookingFor: ["Your personal contribution", "Technical decisions and why", "Measurable or visible outcome"],
        answerOutline: lines.length ? [...lines.map((l) => `From your resume: ${l}`), "Explain your role, the key decision you made, and the result"] : [STORY("the work you are proudest of")],
        followUps: ["What would you do differently now?"],
      }];
    }
    case "role":
      return [{
        ...base, category, topic: FIXED_TOPIC.role!,
        question: "Why do you want this role, and what would you focus on in your first 90 days?",
        lookingFor: ["Motivation tied to the job's actual requirements", "Research on the company and product", "A realistic first-90-days plan"],
        answerOutline: ["Link two or three of the job's requirements to your own experience", "Show what you know about the product and team", "Outline learning first, then a first small delivery", "End with a question for them"],
        followUps: ["What do you expect to find hardest here?"],
      }, {
        ...base, category, topic: FIXED_TOPIC.role!,
        question: "What do you know about our product, and what would you improve first?",
        lookingFor: ["Real research on the product", "User-focused reasoning", "Humility about missing context"],
        answerOutline: ["Describe the product in one sentence as a user sees it", "Name one strength you noticed", "Suggest one improvement and how you would test it", "Say what you would need to learn first"],
      }];
  }
}

/** Final set: required categories present, 8-25 questions, deduped, in category order. */
export function finalizeQuestions(drafts: Draft[], required: QuestionCategory[], ctx: Parameters<typeof fallbackQuestions>[1]): Draft[] {
  const seen = new Set<string>();
  const uniq = (xs: Draft[]) => xs.filter((d) => {
    const k = d.question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return !seen.has(k) && !!seen.add(k);
  });
  let out = uniq(drafts);
  for (const c of required) if (!out.some((d) => d.category === c)) out.push(...uniq(fallbackQuestions(c, ctx)));
  for (const c of required) if (out.length < MIN_QUESTIONS) out.push(...uniq(fallbackQuestions(c, ctx)).slice(0, MIN_QUESTIONS - out.length));
  // Over the cap: keep every category represented (round-robin over categories, each in model order).
  if (out.length > MAX_QUESTIONS) {
    const byCat = CATEGORIES.map((c) => out.filter((d) => d.category === c));
    const keep: Draft[] = [];
    for (let i = 0; keep.length < MAX_QUESTIONS; i++) for (const l of byCat) if (l[i] && keep.length < MAX_QUESTIONS) keep.push(l[i]);
    out = keep;
  }
  return out.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

export function interviewPrompt(kind: "tech" | "story", ctx: {
  title: string; level: Level; job: string | null; resume: string | null; topics: Pick<StoredTopic, "name">[]; categories: QuestionCategory[]; n: number; sources: SourceRef[];
}): string {
  const story = kind === "story";
  return (
    `[[INTERVIEW kind=${kind} n=${ctx.n}]]\nGoal: ${ctx.title}\nLevel: ${ctx.level}\nCategories: ${ctx.categories.join(", ")}\n` +
    `Topics: ${ctx.topics.map((t) => t.name).filter((n) => !isPractice(n)).join("; ")}\n` +
    `Write ${ctx.n} likely interview questions for this candidate, most important first, using ONLY these categories ` +
    `(technical = skills/technologies from the job; system_design = design and scale; role = this company/role; ` +
    `behavioral = past behaviour; resume = probing the candidate's own resume). For each give: category, topic (for ` +
    `technical, one of the Topics), question, lookingFor (2-4 things the interviewer wants to hear), answerOutline (3-6 ` +
    `short bullets), followUps (0-3), difficulty (beginner|intermediate|advanced)` +
    (story
      ? `. For behavioral and resume questions the answerOutline must use ONLY facts from the Resume below, as STAR ` +
        `(situation, task, action, result); never invent employers, numbers, tools or achievements. If the resume has no ` +
        `evidence for a question, the outline is one bullet: "Prepare a story about ...".`
      : `, sources (indexes of the Sources below that the question draws on, may be empty). Prefer questions from the ` +
        `interview banks among the Sources.`) +
    (ctx.job ? `\n\nJob description:\n"""\n${ctx.job.slice(0, 3000)}\n"""` : "") +
    (ctx.resume ? `\n\nResume:\n"""\n${ctx.resume.slice(0, 3000)}\n"""` : "") +
    (!story && ctx.sources.length ? `\n\nSources:\n${ctx.sources.map((s, i) => `[${i}] ${s.title}${s.topic ? ` (${s.topic})` : ""}`).join("\n")}` : "")
  );
}

/** Interview banks the question prompt prefers as sources. */
export const INTERVIEW_BANKS = [
  "github:kdn251/interviews", "github:Olshansk/interview", "github:DopplerHQ/awesome-interview-questions", "github:yangshun/tech-interview-handbook",
  "github:jwasham/coding-interview-university", "github:donnemartin/system-design-primer", "github:PavelGrigoryevDS/awesome-data-analysis",
];

/** Sources for question grounding: the goal's linked items, interview banks first, then by relevance. */
export async function questionSources(goalId: string, limit = 20): Promise<SourceRef[]> {
  return q<SourceRef>(
    `SELECT ci.title, ci.canonical_url AS url, gi.topic FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
      WHERE gi.goal_id = $1 ORDER BY (ci.source = ANY($2) OR ci.title ILIKE '%interview%') DESC, gi.relevance DESC, ci.canonical_url LIMIT $3`,
    [goalId, INTERVIEW_BANKS, limit],
  );
}

/**
 * Interview mode of a research run: 1-2 batched LLM calls (technical/system design/role; behavioral/resume), guarded,
 * topped up with deterministic questions, stored PRIVATELY. Skipped when the goal already has questions.
 */
export async function createInterviewQuestions(args: {
  goal: { id: string; title: string; level: Level; context: string | null; resume_text: string | null };
  userId: string;
  topics: Pick<StoredTopic, "name">[];
  callsLeft: () => number;
  llm: <T>(schema: z.ZodType<T>, prompt: string) => Promise<T>;
}): Promise<number> {
  const { goal, topics } = args;
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM interview_questions WHERE goal_id = $1`, [goal.id]);
  if (n) return 0;
  const resume = goal.resume_text;
  const required = requiredCategories(goal.level, goal.context, resume);
  const sources = await questionSources(goal.id);
  const ctx = { topics, resume, job: goal.context, level: goal.level, sources };
  const techCats = required.filter((c) => c === "technical" || c === "system_design" || c === "role");
  const storyCats = required.filter((c) => c === "behavioral" || c === "resume");
  const calls: { kind: "tech" | "story"; categories: QuestionCategory[]; n: number }[] =
    args.callsLeft() >= 2 ? [{ kind: "tech", categories: techCats, n: 12 }, { kind: "story", categories: storyCats, n: resume ? 7 : 4 }]
    : args.callsLeft() === 1 ? [{ kind: "story", categories: required, n: 14 }] // one call: resume-grounding rules apply to all
    : [];
  const drafts: Draft[] = [];
  for (const c of calls) {
    try {
      const out = await args.llm(QuestionsSchema, interviewPrompt(c.kind, { ...ctx, title: goal.title, categories: c.categories, n: c.n }));
      drafts.push(...normalizeQuestions(out.questions, { ...ctx, fallback: c.categories[0], allowed: c.categories }));
    } catch (e) {
      console.warn("[research] interview questions call failed:", e);
    }
  }
  const final = finalizeQuestions(drafts, required, ctx);
  await q(
    `INSERT INTO interview_questions (user_id, goal_id, ord, category, topic, question, looking_for, answer_outline, follow_ups, difficulty, sources)
     SELECT $1, $2, u.ord, u.category, u.topic, u.question, ARRAY(SELECT jsonb_array_elements_text(u.lf::jsonb)),
            ARRAY(SELECT jsonb_array_elements_text(u.ao::jsonb)), ARRAY(SELECT jsonb_array_elements_text(u.fu::jsonb)), u.difficulty, u.sources::jsonb
       FROM unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])
            AS u(ord, category, topic, question, lf, ao, fu, difficulty, sources)`,
    [
      args.userId, goal.id, final.map((_, i) => i), final.map((d) => d.category), final.map((d) => d.topic), final.map((d) => d.question),
      final.map((d) => JSON.stringify(d.lookingFor)), final.map((d) => JSON.stringify(d.answerOutline)), final.map((d) => JSON.stringify(d.followUps)),
      final.map((d) => d.difficulty), final.map((d) => JSON.stringify(d.sources)),
    ],
  );
  return final.length;
}

export const QUESTION_COLS = `iq.id, iq.category, iq.topic, iq.question, iq.looking_for AS "lookingFor", iq.answer_outline AS "answerOutline",
  iq.follow_ups AS "followUps", iq.difficulty, iq.sources`;

/** A user's questions for one of their goals (optionally one category), in generation order. */
export async function listQuestions(userId: string, goalId: string, category?: QuestionCategory): Promise<InterviewQuestion[]> {
  return q<InterviewQuestion>(
    `SELECT ${QUESTION_COLS} FROM interview_questions iq WHERE iq.goal_id = $1 AND iq.user_id = $2 AND ($3::text IS NULL OR iq.category = $3)
      ORDER BY iq.ord`,
    [goalId, userId, category ?? null],
  );
}
