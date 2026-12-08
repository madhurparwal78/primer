import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { introducedTerms, keywords, resumeAllText, scoreResume, skillTerms } from "@/lib/resume";
import type { Resume, TailorResult } from "@/lib/types";

export const TAILOR_FAILED = "Couldn't tailor your resume right now. Try again in a few minutes.";

const TailorSchema = z.object({
  summaryLines: z.array(z.string()).nullable().optional(),
  summary: z.string().nullable().optional(), // models sometimes answer the v1 shape: split into lines
  bullets: z.array(z.object({ id: z.number(), after: z.string(), reason: z.string().optional() })).optional(),
  skills: z.object({ functional: z.array(z.string()).optional(), technical: z.array(z.string()).optional() }).nullable().optional(),
});

const SYSTEM =
  "You are a careful resume editor. Respond only with JSON matching the schema. You only reword what the resume already " +
  "says: never add employers, titles, dates, metrics, numbers, tools or achievements that are not in the resume.";

/** The only text a rewrite may add that the resume doesn't contain, and only to a bullet that has no number. */
export const METRIC_PLACEHOLDER = "[add metric]";
const MAX_BULLET = 220;

type BulletRef = { section: "experience" | "projects"; entry: number; index: number; text: string };
const bulletRefs = (r: Resume): BulletRef[] => [
  ...r.experience.flatMap((e, entry) => e.bullets.map((text, index) => ({ section: "experience" as const, entry, index, text }))),
  ...r.projects.flatMap((p, entry) => p.bullets.map((text, index) => ({ section: "projects" as const, entry, index, text }))),
];

/** Job lines that aren't "nice to have": the keywords a missing one counts as a gap. */
const requiredText = (job: string) => job.split("\n").filter((l) => !/nice to have|bonus|\bplus\b|preferred|ideally/i.test(l)).join("\n");

/**
 * Top 15 job keywords by importance: mentions + named skill/tool (x2) + in the title line (x2) + in a required (not
 * nice-to-have) line. Deterministic; priority 1 = most important.
 */
export function rankKeywords(jobText: string, have: string[]): NonNullable<TailorResult["keywords"]> {
  const kws = keywords(jobText, 40, 10);
  const skills = new Set(skillTerms(jobText, kws));
  const required = ` ${requiredText(jobText).toLowerCase()} `;
  const title = ` ${jobText.split("\n")[0].toLowerCase()} `;
  const count = (k: string) => (jobText.toLowerCase().match(new RegExp(`(?<![\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu")) ?? []).length;
  const has = (hay: string, k: string) => new RegExp(`(?<![\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(hay);
  return kws
    .map((term, i) => ({ term, i, s: count(term) + (skills.has(term) ? 2 : 0) + (has(title, term) ? 2 : 0) + (has(required, term) ? 1 : 0) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 15)
    .map((x, i) => ({ term: x.term, priority: i + 1, inResume: have.includes(x.term) }));
}

/** Specific resume facts a summary line must name at least one of: skills, employers, titles, projects, schools, numbers. */
function resumeFacts(r: Resume, evidenced: string[]): string[] {
  return [
    ...r.skills, ...evidenced, ...r.experience.flatMap((e) => [e.company, e.title]), ...r.projects.map((p) => p.name),
    ...r.education.flatMap((e) => [e.school, e.degree]), ...(resumeAllText(r).match(/\d+(?:\.\d+)?/g) ?? []),
  ].map((f) => f.trim().toLowerCase()).filter((f) => f.length >= 2);
}

export function tailorPrompt(resume: Resume, jobText: string, evidenced: string[], refs: BulletRef[]): string {
  return (
    `[[TAILOR]]\nJob description:\n"""\n${jobText.slice(0, 3000)}\n"""\n` +
    `Job keywords the resume already supports, most important first: ${evidenced.join(", ") || "(none)"}\n` +
    `Tailor this resume to the job using ONLY what the resume already says. Never add an employer, title, date, metric, ` +
    `number, tool or skill that is not in the resume.\n` +
    `1. summaryLines: exactly 3 lines, each built on one specific fact from the resume (a role, employer, project, skill ` +
    `or number it states) and aimed at the job.\n` +
    `2. bullets: rewrite bullets with Google's XYZ formula, "Accomplished [X] as measured by [Y], by doing [Z]": lead ` +
    `with the result (X), then how it was measured (Y), then the method or key skill (Z), under 2 lines (max ${MAX_BULLET} ` +
    `characters), starting with a strong verb, using the job's keywords only where the bullet supports them. Keep ` +
    `existing numbers. If a bullet has no number, you may end the result with the literal placeholder "${METRIC_PLACEHOLDER}" ` +
    `for the user to fill in; never make a number up. Return ONLY the bullets you changed, as [{id, after, reason}].\n` +
    `3. skills: {functional, technical} skills the resume shows (technical = tools, languages, platforms; functional = ` +
    `practices like incident response or schema design), most relevant to the job first. Only skills the resume evidences.\n\n` +
    `Summary: ${resume.summary || "(empty)"}\nSkills: ${resume.skills.join(", ")}\nBullets:\n` +
    refs.map((b, i) => `B${i}: ${b.text}`).join("\n") +
    `\n\nFull resume (reference):\n${resumeAllText(resume).slice(0, 4000)}`
  );
}

/** Pure part of tailoring: guard the model's rewrites and score the result. Exported for tests. */
export function buildTailorResult(resume: Resume, jobText: string, out: z.infer<typeof TailorSchema>): { result: TailorResult; dropped: number } {
  const ref = resumeAllText(resume);
  const refLower = ` ${ref.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  const jobKw = keywords(jobText);
  const before = scoreResume(resume, jobText);
  const evidenced = skillTerms(jobText, before.matched);
  const refs = bulletRefs(resume);
  let dropped = 0;
  const lower = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  const added = (b: string, a: string) => before.matched.filter((k) => lower(a).includes(` ${k} `) && !lower(b).includes(` ${k} `));
  // A bullet without a number may carry the exact metric placeholder; everything else must already be in the resume.
  const safeBullet = (b: string, a: string) => {
    if (!a || a === b.trim()) return false;
    const placeholder = a.includes(METRIC_PLACEHOLDER);
    const ok = a.length <= MAX_BULLET && !(placeholder && /\d/.test(b)) && !introducedTerms(a.replaceAll(METRIC_PLACEHOLDER, ""), ref, jobKw).length;
    if (!ok) dropped++;
    return ok;
  };
  const seen = new Set<number>();
  const bullets: TailorResult["bullets"] = [];
  for (const o of out.bullets ?? []) {
    const r = refs[o.id];
    const after = o.after.replace(/\s+/g, " ").trim().replace(/^[-•*]\s*/, "");
    if (!r || seen.has(o.id) || !safeBullet(r.text, after)) continue;
    seen.add(o.id);
    bullets.push({ section: r.section, entry: r.entry, index: r.index, before: r.text, after, reason: (o.reason ?? "").trim().slice(0, 200), keywordsAdded: added(r.text, after) });
  }
  // Summary: exactly 3 lines, each naming a resume fact and introducing nothing; otherwise no summary suggestion.
  const facts = resumeFacts(resume, evidenced);
  const rawLines = out.summaryLines ?? out.summary?.split(/\n|(?<=\.)\s+/) ?? [];
  const lines = rawLines.map((l) => l.replace(/^[-•*\d.)\s]+/, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const grounded = lines.length === 3 && lines.every((l) => l.length <= 200 && !introducedTerms(l, ref, jobKw).length && facts.some((f) => lower(l).includes(` ${f} `) || l.toLowerCase().includes(f) && /\d/.test(f)));
  if (lines.length && !grounded) dropped++;
  const summary = grounded ? { before: resume.summary, after: lines.join("\n") } : null;
  const skillWords = lower(resume.skills.join(" , "));
  const skillsToAdd = evidenced.filter((k) => !skillWords.includes(` ${k} `));
  const required = new Set(skillTerms(jobText, keywords(requiredText(jobText))));
  const keywordsRanked = rankKeywords(jobText, before.matched);
  const result: TailorResult = {
    scoreBefore: before.score,
    scoreAfter: 0,
    missingKeywords: before.missing,
    summary,
    bullets,
    skillsToAdd,
    gaps: before.missing.filter((k) => required.has(k)),
    keywords: keywordsRanked,
    skillsSection: skillsSection(resume, out.skills ?? null, evidenced, keywordsRanked.map((k) => k.term), refLower),
  };
  result.scoreAfter = scoreResume(applyTailor(resume, result, bullets.map((_, i) => i), true, true), jobText).score;
  return { result, dropped };
}

/**
 * Skills the resume evidences (words present in it), in the resume's own spelling, job-priority first. Technical =
 * the model's technical list + job tools the resume shows + the resume's skills; functional = the model's list. null
 * when empty. Unevidenced job skills never appear here (they're gaps).
 */
function skillsSection(resume: Resume, model: { functional?: string[]; technical?: string[] } | null, evidenced: string[], priority: string[], refLower: string): TailorResult["skillsSection"] {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").trim();
  const inResume = (s: string) => !!norm(s) && refLower.includes(` ${norm(s)} `);
  const spelling = new Map(resume.skills.map((s) => [norm(s), s]));
  const rank = (s: string) => { const i = priority.findIndex((p) => norm(s) === p || norm(s).includes(p)); return i < 0 ? 99 : i; };
  const pick = (xs: string[], skip = new Set<string>()) => {
    const seen = new Set(skip);
    return xs.map((x) => x.replace(/\s+/g, " ").trim().slice(0, 60)).filter((x) => x && inResume(x) && !seen.has(norm(x)) && !!seen.add(norm(x)))
      .map((x) => spelling.get(norm(x)) ?? x)
      .map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map((v) => v.x);
  };
  const technical = pick([...(model?.technical ?? []), ...evidenced, ...resume.skills]).slice(0, 20);
  const functional = pick(model?.functional ?? [], new Set(technical.map(norm))).slice(0, 10);
  return technical.length || functional.length ? { functional, technical } : null;
}

/** A tailored COPY of the resume with the accepted suggestions applied (the input is never mutated). */
export function applyTailor(resume: Resume, r: Pick<TailorResult, "summary" | "bullets" | "skillsToAdd" | "skillsSection">, accept: number[], summary: boolean, skills: boolean): Resume {
  const out: Resume = structuredClone(resume);
  for (const i of new Set(accept)) {
    const b = r.bullets[i];
    const list = b && (b.section === "experience" ? out.experience[b.entry]?.bullets : out.projects[b.entry]?.bullets);
    if (list && b.index < list.length) list[b.index] = b.after;
  }
  if (summary && r.summary) out.summary = r.summary.after;
  if (skills) {
    const groups = r.skillsSection;
    const merged = [...(groups?.technical ?? []), ...(groups?.functional ?? []), ...out.skills, ...r.skillsToAdd];
    out.skills = merged.filter((s, i) => merged.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i).slice(0, 100);
    if (groups) out.skillGroups = groups;
  }
  return out;
}

/** One guarded tailoring LLM call (also used by apply prep). */
export async function tailorResume(resume: Resume, jobText: string): Promise<{ result: TailorResult; dropped: number }> {
  const before = scoreResume(resume, jobText);
  const evidenced = rankKeywords(jobText, before.matched).filter((k) => k.inResume).map((k) => k.term);
  const { output } = await llmObject(TailorSchema, SYSTEM, tailorPrompt(resume, jobText, evidenced, bulletRefs(resume)));
  return buildTailorResult(resume, jobText, output);
}

/** Worker job: one LLM call, guarded. A duplicate delivery (row no longer queued) is a no-op. */
export async function runTailor(id: string): Promise<void> {
  const [job] = await q<{ job_text: string; resume: Resume }>(
    `UPDATE tailor_jobs SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING job_text, resume`,
    [id],
  );
  if (!job) return;
  try {
    const { result, dropped } = await tailorResume(job.resume, job.job_text);
    console.log(`[tailor] ${id}: kept ${result.bullets.length} bullet rewrites${result.summary ? " + summary" : ""}, dropped ${dropped} unsafe`);
    await q(`UPDATE tailor_jobs SET status = 'ready', result = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(result)]);
  } catch (e) {
    console.error(`[tailor] ${id} failed:`, e);
    await q(`UPDATE tailor_jobs SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`, [
      id, TAILOR_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000),
    ]);
  }
}

/** Queue a tailoring job (snapshots job text + resume), within the per-user daily cap. */
export function requestTailor(userId: string, input: { goalId: string | null; jobText: string; resume: Resume }): Promise<{ id: string } | "daily_limit"> {
  return cappedJob({
    userId, table: "tailor_jobs", cap: config.TAILOR_DAILY_CAP, queue: "tailor", failMsg: TAILOR_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(
      `INSERT INTO tailor_jobs (user_id, goal_id, job_text, resume) VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, input.goalId, input.jobText, JSON.stringify(input.resume)],
    )).rows[0].id,
  });
}
