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

const field = (max: number) => z.string().trim().max(max);
const StoryFields = z.object({
  title: field(160).min(1),
  situation: field(2000),
  task: field(2000),
  action: field(3000),
  result: field(2000),
  metrics: z.array(field(200).min(1)).max(10),
  competencies: z.array(z.enum(COMPETENCIES)).max(10),
  source: z.enum(["user", "resume_draft"]),
});
// PATCH has no defaults: zod 4 applies inner defaults even under .partial(), which would wipe omitted fields.
export const StoryPatch = StoryFields.partial();
export const StoryBody = StoryFields.extend({
  situation: StoryFields.shape.situation.default(""), task: StoryFields.shape.task.default(""), action: StoryFields.shape.action.default(""),
  result: StoryFields.shape.result.default(""), metrics: StoryFields.shape.metrics.default([]), competencies: StoryFields.shape.competencies.default([]),
  source: StoryFields.shape.source.default("user"),
});
export const STORY_FIELDS = {
  title: "Give the story a title (up to 160 characters).",
  situation: "The situation can be up to 2,000 characters.",
  task: "The task can be up to 2,000 characters.",
  action: "The action can be up to 3,000 characters.",
  result: "The result can be up to 2,000 characters.",
  metrics: "Add up to 10 metrics, each up to 200 characters.",
  competencies: `Pick competencies from: ${COMPETENCIES.join(", ")}.`,
  source: "Source must be user or resume_draft.",
};

const COLS = `id, title, situation, task, action, result, metrics, competencies, source, updated_at AS "updatedAt"`;
type Row = Omit<Story, "updatedAt"> & { updatedAt: Date };
const toStory = (r: Row): Story => ({ ...r, updatedAt: r.updatedAt.toISOString() });

export async function listStories(userId: string): Promise<Story[]> {
  return (await q<Row>(`SELECT ${COLS} FROM stories WHERE user_id = $1 ORDER BY updated_at DESC, id`, [userId])).map(toStory);
}

export async function createStory(userId: string, s: z.infer<typeof StoryBody>): Promise<Story | "limit"> {
  const [row] = await q<Row>(
    `INSERT INTO stories (user_id, title, situation, task, action, result, metrics, competencies, source)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 WHERE (SELECT count(*) FROM stories WHERE user_id = $1) < $10 RETURNING ${COLS}`,
    [userId, s.title, s.situation, s.task, s.action, s.result, s.metrics, s.competencies, s.source, MAX_STORIES]);
  return row ? toStory(row) : "limit";
}

export async function updateStory(userId: string, id: string, p: z.infer<typeof StoryPatch>): Promise<Story | null> {
  const [row] = await q<Row>(
    `UPDATE stories SET title = coalesce($3, title), situation = coalesce($4, situation), task = coalesce($5, task),
            action = coalesce($6, action), result = coalesce($7, result), metrics = coalesce($8, metrics),
            competencies = coalesce($9, competencies), source = coalesce($10, source), updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`,
    [id, userId, p.title ?? null, p.situation ?? null, p.task ?? null, p.action ?? null, p.result ?? null, p.metrics ?? null, p.competencies ?? null, p.source ?? null]);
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
export const storyCoverage = async (userId: string) => coverageOf(await listStories(userId));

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

export function storiesPrompt(resume: Resume): string {
  return (
    `[[STORIES]]\nResume:\n"""\n${resumeAllText(resume).slice(0, 6000)}\n"""\n` +
    `Draft 4-8 STAR interview stories from distinct pieces of work in this resume. For each: title (under 10 words), ` +
    `situation, task, action, result (1-3 sentences each, first person), metrics (numbers stated in the resume, verbatim), ` +
    `competencies (1-3 of: ${COMPETENCIES.join(", ")}). Use ONLY facts in the resume. Where a part of the story is not ` +
    `in the resume, write exactly "${PLACEHOLDER}" for it instead of inventing anything.`
  );
}

const STAR = ["situation", "task", "action", "result"] as const;

/** Pure: guard model drafts (drop ungrounded sentences, metrics, unknown competencies), top up from resume bullets, 4-8. */
export function buildDrafts(resume: Resume, raw: z.infer<typeof DraftSchema>["stories"]): { drafts: StoryDraft[]; dropped: number } {
  const ref = resumeAllText(resume);
  let dropped = 0;
  const ground = (t: string | undefined) => {
    const g = groundText((t ?? "").trim(), ref);
    dropped += g.dropped;
    return g.text.replace(/\s+/g, " ").trim().slice(0, 2000) || PLACEHOLDER;
  };
  const drafts: StoryDraft[] = [];
  for (const s of raw) {
    const star = Object.fromEntries(STAR.map((k) => [k, ground(s[k])])) as Record<(typeof STAR)[number], string>;
    if (star.action === PLACEHOLDER && star.result === PLACEHOLDER) continue; // nothing grounded to tell
    const title = ground(s.title);
    const metrics = (s.metrics ?? []).map((m) => m.trim().slice(0, 200)).filter((m) => m && /\d/.test(m) && !introducedTerms(m, ref).length);
    dropped += (s.metrics?.length ?? 0) - metrics.length;
    drafts.push({
      title: title === PLACEHOLDER ? `Story ${drafts.length + 1}` : title.slice(0, 160), ...star,
      metrics: [...new Set(metrics)].slice(0, 5),
      competencies: [...new Set((s.competencies ?? []).map((c) => c.toLowerCase().trim()))].filter((c): c is Competency => (COMPETENCIES as readonly string[]).includes(c)).slice(0, 3),
      source: "resume_draft",
    });
  }
  // Fewer than 4: one story per unused resume bullet (verbatim action, other parts left for the user).
  const used = drafts.map((d) => d.action.toLowerCase()).join("\n");
  const bullets = [
    ...resume.experience.flatMap((e) => e.bullets.map((b) => ({ b, where: [e.title, e.company].filter(Boolean).join(" at ") }))),
    ...resume.projects.flatMap((p) => p.bullets.map((b) => ({ b, where: p.name }))),
  ].filter(({ b }) => b.trim().length >= 5 && !used.includes(b.toLowerCase()));
  for (const { b, where } of bullets) {
    if (drafts.length >= 4) break;
    drafts.push({
      title: (where || b).slice(0, 160), situation: where || PLACEHOLDER, task: PLACEHOLDER, action: b.trim(), result: PLACEHOLDER,
      metrics: /\d/.test(b) ? [b.trim().slice(0, 200)] : [], competencies: [], source: "resume_draft",
    });
  }
  return { drafts: drafts.slice(0, 8), dropped };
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
