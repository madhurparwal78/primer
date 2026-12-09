import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { introducedTerms, keywords, resumeAllText } from "@/lib/resume";
import { canonSkill, lexiconSkills, listingSkills, termPattern, type SkillTerm } from "@/lib/skills";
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

// ---- job terms: the recruiter-search skill terms (skills.ts), never places, employers, degrees or filler ----
const LOCATIONS = new Set(("india bengaluru bangalore hyderabad pune chennai mumbai delhi ncr noida gurgaon gurugram kolkata ahmedabad kochi jaipur " +
  "karnataka maharashtra telangana usa us uk europe emea apac asia remote hybrid onsite london berlin singapore dubai").split(" "));
const DEGREES = new Set("b.e b.e. be b.tech btech b.sc bsc m.e m.tech mtech m.sc msc mca bca mba phd ph.d bachelor bachelors master masters degree graduate postgraduate diploma".split(" "));
const GENERIC = new Set(("learning risk data team work ml/ai ai/ml models model analytics insights business product products problem problems impact " +
  "stakeholders experience years skills tools platform platforms solutions systems system science engineer engineering scientist analyst").split(" "));

/** Employer names a job text names: "Company: X", "About X", "at/join X", "X is hiring", the title line's "... at X". */
export function jobCompanies(jobText: string): string[] {
  const NAME = "([A-Z][\\w&.'-]*(?:\\s+[A-Z][\\w&.'-]*){0,2})";
  const pats = [new RegExp(`^(?:company|employer|organi[sz]ation)\\s*[:\\-]\\s*${NAME}`, "gm"), new RegExp(`\\bAbout\\s+${NAME}`, "g"),
    new RegExp(`\\b(?:[Aa]t|[Jj]oin|@)\\s+${NAME}`, "g"), new RegExp(`${NAME}\\s+(?:is hiring|is looking|is seeking|is a |is an |was founded)`, "g")];
  const out = new Set<string>();
  for (const re of pats) for (const m of jobText.slice(0, 6000).matchAll(re)) {
    const name = m[1].replace(/[.,]+$/, "").trim();
    if (name.length >= 2 && !/^(Us|Our|The|We|This|Least|Scale|Home|Work|Every|A|An|Least)$/.test(name.split(/\s+/)[0]) && !lexiconSkills(name).has(canonSkill(name))) out.add(name);
  }
  return [...out];
}

/** Noise a keyword list must never show: places, degrees, filler words, the job's own employer. */
function isNoise(term: string, companyWords: Set<string>): boolean {
  const t = term.toLowerCase();
  return LOCATIONS.has(t) || DEGREES.has(t) || DEGREES.has(t.replace(/\.$/, "")) || GENERIC.has(t) || companyWords.has(t) || /^\d/.test(t) ||
    t.split(" ").every((w) => LOCATIONS.has(w) || DEGREES.has(w) || GENERIC.has(w) || companyWords.has(w));
}

/** The job's skill terms (weighted; lexicon + the resume's own skills + named tools the resume mentions), noise removed. */
export function jobTerms(resume: Resume, jobText: string): SkillTerm[] {
  const companies = jobCompanies(jobText);
  const companyWords = new Set(companies.flatMap((c) => c.toLowerCase().split(/\s+/)));
  const lower = ` ${resumeAllText(resume).toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  return listingSkills(jobText, companies.join(" | "), resume.skills, lower).filter((t) => !isNoise(t.term, companyWords));
}

/**
 * Recruiter search match for tailoring (0-100): weighted share of the job's terms the resume shows, where a term shown
 * both in the Skills list and in the experience/projects/summary counts 1, and in only one of them 0.7 (recruiters
 * filter on the skills field, then read the roles for evidence). Curved ^0.7 like the resume checks' search match.
 */
export function tailorScore(resume: Resume, terms: SkillTerm[]): { score: number; matched: string[]; missing: string[] } {
  const skills = new Set(resume.skills.map(canonSkill));
  const skillsText = resume.skills.join(", ");
  const body = [resume.headline, resume.summary, ...resume.experience.flatMap((e) => [e.title, ...e.bullets]), ...resume.projects.flatMap((p) => [p.name, ...p.bullets]),
    ...resume.education.map((e) => e.details)].join("\n");
  let got = 0;
  const matched: string[] = [];
  for (const t of terms) {
    const re = termPattern(t.term);
    const inSkills = skills.has(t.term) || re.test(skillsText);
    const inBody = re.test(body);
    if (inSkills || inBody) matched.push(t.term);
    got += t.weight * (inSkills && inBody ? 1 : inSkills || inBody ? 0.7 : 0);
  }
  const total = terms.reduce((n, t) => n + t.weight, 0);
  return { score: total ? Math.round(100 * Math.pow(got / total, 0.7)) : 0, matched, missing: terms.map((t) => t.term).filter((t) => !matched.includes(t)) };
}

/** Score of the tailored copy with exactly these suggestions accepted (the apply route reports it). */
export const scoreAccepted = (resume: Resume, jobText: string, r: Pick<TailorResult, "summary" | "bullets" | "skillsToAdd" | "skillsSection">, accept: number[], summary: boolean, skills: boolean) =>
  tailorScore(applyTailor(resume, r, accept, summary, skills), jobTerms(resume, jobText)).score;

/**
 * Top 15 job terms by importance: weight (required 1, nice-to-have 0.5, title x1.5) x2, + mentions, + lexicon skill.
 * Deterministic; priority 1 = most important.
 */
export function rankKeywords(jobText: string, terms: SkillTerm[], have: string[]): NonNullable<TailorResult["keywords"]> {
  const count = (t: string) => jobText.split("\n").filter((l) => termPattern(t).test(l)).length;
  return terms
    .map((t, i) => ({ term: t.term, i, s: 2 * t.weight + Math.min(count(t.term), 4) + (t.lexicon ? 1 : 0) }))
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
  const terms = jobTerms(resume, jobText);
  const jobKw = [...keywords(jobText), ...terms.map((t) => t.term)];
  const before = tailorScore(resume, terms);
  const evidenced = before.matched;
  const refs = bulletRefs(resume);
  let dropped = 0;
  const lower = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  const added = (b: string, a: string) => before.matched.filter((k) => termPattern(k).test(a) && !termPattern(k).test(b));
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
  const skillSet = new Set(resume.skills.map(canonSkill));
  const skillsToAdd = evidenced.filter((k) => !skillSet.has(k) && !termPattern(k).test(resume.skills.join(", ")));
  const required = new Set(terms.filter((t) => t.weight >= 1 && t.lexicon).map((t) => t.term));
  const keywordsRanked = rankKeywords(jobText, terms, before.matched);
  const companyWords = new Set(jobCompanies(jobText).flatMap((c) => c.toLowerCase().split(/\s+/)));
  const result: TailorResult = {
    scoreBefore: before.score,
    scoreAfter: 0,
    missingKeywords: before.missing,
    summary,
    bullets,
    skillsToAdd,
    gaps: before.missing.filter((k) => required.has(k)),
    keywords: keywordsRanked,
    skillsSection: skillsSection(ref, resume, out.skills ?? null, evidenced, keywordsRanked.map((k) => k.term), refLower, companyWords),
  };
  // Everything accepted: the best this tailoring can reach without inventing anything.
  result.scoreAfter = Math.max(before.score, tailorScore(applyTailor(resume, result, bullets.map((_, i) => i), true, true), terms).score);
  return { result, dropped };
}

/**
 * Skills the resume evidences (words present in it), in the resume's own spelling, job-priority first. Technical =
 * the model's technical list + job tools the resume shows + the resume's skills; functional = the model's list. null
 * when empty. Unevidenced job skills never appear here (they're gaps).
 */
function skillsSection(ref: string, resume: Resume, model: { functional?: string[]; technical?: string[] } | null, evidenced: string[], priority: string[], refLower: string, companyWords: Set<string>): TailorResult["skillsSection"] {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").trim();
  const inResume = (s: string) => !!norm(s) && refLower.includes(` ${norm(s)} `);
  const spelling = new Map(resume.skills.map((s) => [norm(s), s]));
  const rank = (s: string) => { const i = priority.findIndex((p) => norm(s) === p || norm(s).includes(p)); return i < 0 ? 99 : i; };
  const pick = (xs: string[], skip = new Set<string>()) => {
    const seen = new Set(skip);
    return xs.map((x) => x.replace(/\s+/g, " ").trim().slice(0, 60)).filter((x) => x && inResume(x) && !isNoise(norm(x), companyWords) && !seen.has(norm(x)) && !!seen.add(norm(x)))
      .map((x) => spelling.get(norm(x)) ?? (x === x.toLowerCase() ? termPattern(x).exec(ref)?.[0] ?? x : x)) // the resume's own spelling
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
  const terms = jobTerms(resume, jobText);
  const evidenced = rankKeywords(jobText, terms, tailorScore(resume, terms).matched).filter((k) => k.inResume).map((k) => k.term);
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
