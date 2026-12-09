import { z } from "zod";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { introducedTerms, resumeAllText } from "@/lib/resume";
import { groundText, PLACEHOLDER } from "@/lib/jobsearch/prep";
import { COMPETENCIES, type Competency, type Resume, type Story, type StoryDraft } from "@/lib/types";

/** Story bank: STAR stories tagged to competencies, PRIVATE per user. Drafts from the resume never invent facts. */
export const STORY_DRAFT_DAILY_CAP = Number(process.env.STORY_DRAFT_DAILY_CAP ?? 5);
export const MAX_STORIES = 50;
export const DRAFT_FAILED = "Couldn't draft stories right now. Try again in a few minutes.";

/** "ownership ." -> "ownership.": no space before punctuation, single spaces. */
export const tidy = (t: string) => t.replace(/[ \t]+([.,;:!?)])/g, "$1").replace(/\( +/g, "(").replace(/[ \t]{2,}/g, " ").trim();
const field = (max: number) => z.string().trim().max(max).transform(tidy);

// Synonyms the UI and models use -> the canonical competency list (one tag per idea: no "teamwork" next to "collaboration").
const COMPETENCY_SYNONYMS: [RegExp, Competency][] = [
  [/^(customer|client|user)s?( focus| obsession| centric\w*| first)?$/, "customer"],
  [/^(team ?work|collaborat\w*|cooperat\w*|working with others|cross[- ]functional\w*)$/, "collaboration"],
  [/^(lead\w*|mentor\w*|people management)$/, "leadership"],
  [/^(owner\w*|accountab\w*|bias for action)$/, "ownership"],
  [/^(conflict\w*( resolution)?|disagree\w*)$/, "conflict"],
  [/^(fail\w*|mistakes?|setbacks?)$/, "failure"],
  [/^(impact|results?|delivering results|deliver\w*)$/, "impact"],
  [/^((dealing with |handling )?ambigu\w*)$/, "ambiguity"],
  [/^(learn\w*|growth( mindset)?|curiosity)$/, "learning"],
  [/^(influenc\w*|persua\w*|stakeholder management)$/, "influence"],
];
export function canonicalCompetency(c: string): Competency | null {
  const k = c.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if ((COMPETENCIES as readonly string[]).includes(k)) return k as Competency;
  return COMPETENCY_SYNONYMS.find(([re]) => re.test(k))?.[1] ?? null;
}
/** Canonical, de-duplicated tags; unknown ones are kept so validation can name them. */
const competencyList = (xs: unknown) =>
  Array.isArray(xs) ? [...new Set(xs.map((x) => (typeof x === "string" ? canonicalCompetency(x) ?? x : x)))] : xs;

const StoryFields = z.object({
  title: field(160).pipe(z.string().min(1)),
  situation: field(2000),
  task: field(2000),
  action: field(3000),
  result: field(2000),
  metrics: z.array(field(200).pipe(z.string().min(1))).max(10),
  competencies: z.preprocess(competencyList, z.array(z.enum(COMPETENCIES)).max(10)),
  source: z.enum(["user", "resume_draft"]),
  draft: z.boolean(),
});
// PATCH has no defaults: zod 4 applies inner defaults even under .partial(), which would wipe omitted fields.
export const StoryPatch = StoryFields.partial();
export const StoryBody = StoryFields.extend({
  situation: StoryFields.shape.situation.default(""), task: StoryFields.shape.task.default(""), action: StoryFields.shape.action.default(""),
  result: StoryFields.shape.result.default(""), metrics: StoryFields.shape.metrics.default([]), competencies: StoryFields.shape.competencies.default([]),
  source: StoryFields.shape.source.default("user"), draft: StoryFields.shape.draft.default(false),
});

/** Fill-in prompts left by drafting ("[add detail]", "[what did you decide and why?]"): any [bracketed words]. */
const HOLE = /\[[^\]\n]*[a-z][^\]\n]*\]/i;
/** Fields of a story that still hold a fill-in prompt (a saved, non-draft story must have none). Pure. */
export const unresolvedFields = (s: Partial<Pick<Story, "title" | "situation" | "task" | "action" | "result" | "metrics">>) =>
  (["title", "situation", "task", "action", "result"] as const).filter((k) => HOLE.test(s[k] ?? "")).concat((s.metrics ?? []).some((m) => HOLE.test(m)) ? ["metrics"] as never[] : []);
export type Unresolved = { unresolved: string[] };
/** 400 naming the fields still holding a prompt; the client can save as a draft ({draft: true}) instead. */
export const unresolvedError = (fields: string[]) =>
  Response.json({ error: `Replace the [bracketed] prompts in ${fields.join(", ")} with something true before saving, or save it as a draft.`,
    code: "unresolved_placeholders", fields }, { status: 400 });

export const STORY_FIELDS = {
  title: "Give the story a title (up to 160 characters).",
  situation: "The situation can be up to 2,000 characters.",
  task: "The task can be up to 2,000 characters.",
  action: "The action can be up to 3,000 characters.",
  result: "The result can be up to 2,000 characters.",
  metrics: "Add up to 10 metrics, each up to 200 characters.",
  competencies: `Pick competencies from: ${COMPETENCIES.join(", ")}.`,
  source: "Source must be user or resume_draft.",
  draft: "draft must be true or false.",
};

const COLS = `id, title, situation, task, action, result, metrics, competencies, source, draft, updated_at AS "updatedAt"`;
type Row = Omit<Story, "updatedAt"> & { updatedAt: Date };
const toStory = (r: Row): Story => ({ ...r, updatedAt: r.updatedAt.toISOString() });

export async function listStories(userId: string): Promise<Story[]> {
  return (await q<Row>(`SELECT ${COLS} FROM stories WHERE user_id = $1 ORDER BY updated_at DESC, id`, [userId])).map(toStory);
}

export async function createStory(userId: string, s: z.infer<typeof StoryBody>): Promise<Story | "limit" | Unresolved> {
  const unresolved = s.draft ? [] : unresolvedFields(s);
  if (unresolved.length) return { unresolved };
  const [row] = await q<Row>(
    `INSERT INTO stories (user_id, title, situation, task, action, result, metrics, competencies, source, draft)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $11 WHERE (SELECT count(*) FROM stories WHERE user_id = $1) < $10 RETURNING ${COLS}`,
    [userId, s.title, s.situation, s.task, s.action, s.result, s.metrics, s.competencies, s.source, MAX_STORIES, s.draft]);
  return row ? toStory(row) : "limit";
}

/** A patch that leaves (or makes) the story final is refused while any field, old or new, still holds a fill-in prompt. */
export async function updateStory(userId: string, id: string, p: z.infer<typeof StoryPatch>): Promise<Story | null | Unresolved> {
  const [cur] = await q<Row>(`SELECT ${COLS} FROM stories WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!cur) return null;
  const next = { ...cur, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) };
  const unresolved = next.draft ? [] : unresolvedFields(next);
  if (unresolved.length) return { unresolved };
  const [row] = await q<Row>(
    `UPDATE stories SET title = coalesce($3, title), situation = coalesce($4, situation), task = coalesce($5, task),
            action = coalesce($6, action), result = coalesce($7, result), metrics = coalesce($8, metrics),
            competencies = coalesce($9, competencies), source = coalesce($10, source), draft = coalesce($11, draft), updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`,
    [id, userId, p.title ?? null, p.situation ?? null, p.task ?? null, p.action ?? null, p.result ?? null, p.metrics ?? null, p.competencies ?? null, p.source ?? null, p.draft ?? null]);
  return row ? toStory(row) : null;
}

export async function deleteStory(userId: string, id: string): Promise<boolean> {
  return (await q(`DELETE FROM stories WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, userId])).length > 0;
}

/** Stories per competency (every competency listed, fewest first after the bank's order) and the uncovered ones. */
export function coverageOf(stories: Pick<Story, "competencies">[]): { competencies: { name: Competency; count: number }[]; gaps: Competency[] } {
  const competencies = COMPETENCIES.map((name) => ({ name, count: stories.filter((s) => s.competencies.includes(name)).length }));
  return { competencies, gaps: competencies.filter((c) => !c.count).map((c) => c.name) };
}
export const storyCoverage = async (userId: string) => coverageOf((await listStories(userId)).filter((s) => !s.draft));

// --- Drafting from the resume (worker) ---

const DraftSchema = z.object({
  stories: z.array(z.object({
    title: z.string(), situation: z.string().optional(), task: z.string().optional(), action: z.string().optional(),
    result: z.string().optional(), metrics: z.array(z.string()).optional(), competencies: z.array(z.string()).optional(),
  })),
});
const SYSTEM =
  "You help a job seeker turn their resume into STAR interview stories. Respond only with JSON matching the schema. " +
  "Use ONLY facts from their resume: never invent employers, titles, dates, numbers, tools, people or achievements.";

export const ASK_HARD = "[what made this hard?]";
export const ASK_DECISION = "[what did you decide and why?]";

export function storiesPrompt(resume: Resume): string {
  return (
    `[[STORIES]]\nResume:\n"""\n${resumeAllText(resume).slice(0, 6000)}\n"""\n` +
    `Draft 4-8 STAR interview stories from distinct pieces of work in this resume, each built for a DIFFERENT competency ` +
    `where the resume allows (ownership, conflict, failure, impact, learning...). A story is not a restated bullet: ` +
    `situation = the context AND what made it hard (a constraint, conflict, risk, deadline or obstacle); task = what you ` +
    `specifically were responsible for; action = the steps you took and the decision you made, with why; result = the ` +
    `outcome. 1-3 sentences each, first person. title (under 10 words), metrics (numbers stated in the resume, verbatim), ` +
    `competencies (1-3 of: ${COMPETENCIES.join(", ")}, the first one the main one). Use ONLY facts in the resume. If the ` +
    `resume does not say what made it hard, write "${ASK_HARD}"; if it does not say what was decided and why, write ` +
    `"${ASK_DECISION}"; for any other missing part write "${PLACEHOLDER}". Never invent anything.`
  );
}

const TENSION = /\b(hard|difficult|challeng\w*|constrain\w*|deadline|conflict|disagree\w*|fail\w*|outage|incident|broken|slow|legacy|risk\w*|pressure|limited|unclear|ambigu\w*|problem|bug|issue|despite|however|but|blocked|struggl\w*|tight)\b/i;
const DECISION = /\b(decid\w*|chose|choose|opted|instead|trade-?offs?|because|so that|prioriti[sz]\w*|weigh\w*|propos\w*|convinc\w*|why)\b/i;
/** Append the coaching prompt when a part lacks tension / a decision (the user fills it in; nothing invented). */
const ask = (text: string, re: RegExp, prompt: string) => (re.test(text) || text.includes(prompt) ? text : text === PLACEHOLDER ? prompt : `${text} ${prompt}`);

/** Competency a resume bullet most plausibly shows (a tag, not a fact). */
const GUESS: [RegExp, Competency][] = [
  [/\b(led|lead|mentor\w*|managed|coached)\b/i, "leadership"], [/\b(fix\w*|outage|incident|on-?call|debug\w*|own\w*)\b/i, "ownership"],
  [/\b(customer|user|client)s?\b/i, "customer"], [/\b(learn\w*|migrat\w*|adopt\w*|new to)\b/i, "learning"],
  [/\b(with|across|partner\w*|cross-?team|stakeholder)\b/i, "collaboration"], [/\d|\b(improv\w*|reduc\w*|increas\w*|cut|grew|sav\w*)\b/i, "impact"],
];

const STAR = ["situation", "task", "action", "result"] as const;

/** Pure: guard model drafts (drop ungrounded sentences, metrics, unknown competencies), top up from resume bullets, 4-8. */
export function buildDrafts(resume: Resume, raw: z.infer<typeof DraftSchema>["stories"]): { drafts: StoryDraft[]; dropped: number } {
  const ref = resumeAllText(resume);
  let dropped = 0;
  const stripAsks = (t: string | undefined) => (t ?? "").replaceAll(ASK_HARD, "").replaceAll(ASK_DECISION, "").trim();
  const ground = (t: string | undefined) => {
    const g = groundText((t ?? "").trim(), ref);
    dropped += g.dropped;
    return tidy(g.text.replace(/\s+/g, " ")).slice(0, 2000) || PLACEHOLDER;
  };
  const drafts: StoryDraft[] = [];
  for (const s of raw) {
    const star = Object.fromEntries(STAR.map((k) => [k, ground(stripAsks(s[k]))])) as Record<(typeof STAR)[number], string>;
    if (star.action === PLACEHOLDER && star.result === PLACEHOLDER) continue; // nothing grounded to tell
    star.situation = ask(star.situation, TENSION, ASK_HARD);
    star.action = ask(star.action, DECISION, ASK_DECISION);
    const title = ground(s.title);
    const metrics = (s.metrics ?? []).map((m) => m.trim().slice(0, 200)).filter((m) => m && /\d/.test(m) && !introducedTerms(m, ref).length);
    dropped += (s.metrics?.length ?? 0) - metrics.length;
    drafts.push({
      title: title === PLACEHOLDER ? `Story ${drafts.length + 1}` : title.slice(0, 160), ...star,
      metrics: [...new Set(metrics)].slice(0, 5),
      competencies: [...new Set((s.competencies ?? []).map(canonicalCompetency))].filter((c): c is Competency => c !== null).slice(0, 3),
      source: "resume_draft",
    });
  }
  // Fewer than 4: one story per unused resume bullet (verbatim action, other parts left for the user).
  const used = drafts.map((d) => d.action.toLowerCase()).join("\n");
  const covered = new Set(drafts.map((d) => d.competencies[0]).filter(Boolean));
  const bullets = [
    ...resume.experience.flatMap((e) => e.bullets.map((b) => ({ b, where: [e.title, e.company].filter(Boolean).join(" at ") }))),
    ...resume.projects.flatMap((p) => p.bullets.map((b) => ({ b, where: p.name }))),
  ].filter(({ b }) => b.trim().length >= 5 && !used.includes(b.toLowerCase()));
  for (const { b, where } of bullets) {
    if (drafts.length >= 4) break;
    const tags = GUESS.filter(([re]) => re.test(b)).map(([, c]) => c);
    // Prefer a competency no other draft covers yet, so the bank spreads across competencies.
    const main = tags.find((c) => !covered.has(c)) ?? tags[0];
    if (main) covered.add(main);
    drafts.push({
      title: (where || b).slice(0, 160), situation: ask(where ? `${where}.` : PLACEHOLDER, TENSION, ASK_HARD), task: PLACEHOLDER,
      action: ask(b.trim(), DECISION, ASK_DECISION), result: PLACEHOLDER,
      metrics: /\d/.test(b) ? [b.trim().slice(0, 200)] : [], competencies: main ? [main] : [], source: "resume_draft",
    });
  }
  // Distinct main competencies first, so the first stories cover different ground.
  const seen = new Set<string>();
  const first = drafts.filter((d) => { const c = d.competencies[0] ?? ""; const fresh = !seen.has(c); seen.add(c); return fresh; });
  return { drafts: [...first, ...drafts.filter((d) => !first.includes(d))].slice(0, 8), dropped };
}

export async function requestStoryDraft(userId: string, resume: Resume): Promise<{ id: string } | "daily_limit"> {
  const [active] = await q<{ id: string }>(`SELECT id FROM story_drafts WHERE user_id = $1 AND status IN ('queued', 'running') AND updated_at > now() - interval '40 minutes'`, [userId]);
  if (active) return { id: active.id };
  return cappedJob({
    // ponytail: cast because cappedJob's table union lives in jobs.ts (not B2's file); widen it there when convenient.
    userId, table: "story_drafts" as "tailor_jobs", cap: STORY_DRAFT_DAILY_CAP, queue: "story-draft", failMsg: DRAFT_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(`INSERT INTO story_drafts (user_id, resume) VALUES ($1, $2) RETURNING id`, [userId, JSON.stringify(resume)])).rows[0].id,
  });
}

export async function getStoryDraft(userId: string, id: string): Promise<{ status: string; error?: string; drafts?: StoryDraft[] } | null> {
  const [row] = await q<{ status: string; error: string | null; drafts: StoryDraft[] | null }>(
    `SELECT status, error, drafts FROM story_drafts WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!row) return null;
  return { status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.drafts ? { drafts: row.drafts } : {}) };
}

/** Worker job: one LLM call → guarded drafts (not saved as stories until the user saves them). */
export async function runStoryDraft(id: string): Promise<void> {
  const [job] = await q<{ resume: Resume }>(
    `UPDATE story_drafts SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING resume`, [id]);
  if (!job) return;
  try {
    const { output } = await llmObject(DraftSchema, SYSTEM, storiesPrompt(job.resume));
    const { drafts, dropped } = buildDrafts(job.resume, output.stories);
    console.log(`[stories] ${id}: ${drafts.length} drafts, dropped ${dropped} ungrounded parts`);
    await q(`UPDATE story_drafts SET status = 'ready', drafts = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(drafts)]);
  } catch (e) {
    console.error(`[stories] ${id} failed:`, e);
    await q(`UPDATE story_drafts SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [id, DRAFT_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}
