import { z } from "zod";
import { q } from "@/lib/db";
import { STOP } from "@/lib/rag";
import type { Resume, StoredTopic } from "@/lib/types";

const str = (max: number) => z.string().trim().max(max);
const httpUrl = z.string().trim().max(500).refine((u) => /^https?:\/\/\S+$/i.test(u), "must be an http(s) URL");

export const ResumeSchema: z.ZodType<Resume> = z.object({
  name: str(120),
  headline: str(200),
  email: str(200),
  phone: str(50),
  location: str(120),
  links: z.array(z.object({ label: str(60), url: httpUrl })).max(10),
  summary: str(2000),
  experience: z.array(z.object({
    company: str(120), title: str(120), location: str(120), start: str(30), end: str(30), bullets: z.array(str(400)).max(12),
  })).max(20),
  education: z.array(z.object({ school: str(160), degree: str(160), start: str(30), end: str(30), details: str(600) })).max(10),
  skills: z.array(str(60)).max(100),
  projects: z.array(z.object({ name: str(120), url: z.union([httpUrl, z.literal("")]), bullets: z.array(str(400)).max(8) })).max(20),
  skillGroups: z.object({ functional: z.array(str(60)).max(50), technical: z.array(str(60)).max(50) }).optional(),
  certifications: z.array(str(200)).max(20).optional(),
});

export async function getResume(userId: string): Promise<{ resume: Resume | null; updatedAt: string | null }> {
  const [row] = await q<{ data: Resume; updated_at: Date }>(`SELECT data, updated_at FROM resumes WHERE user_id = $1`, [userId]);
  return { resume: row?.data ?? null, updatedAt: row ? row.updated_at.toISOString() : null };
}

export async function saveResume(userId: string, resume: Resume): Promise<void> {
  await q(
    `INSERT INTO resumes (user_id, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [userId, JSON.stringify(resume)],
  );
}

// Job-ad boilerplate that is never a skill.
const JOB_STOP = new Set(
  ("experience years year work working team teams role roles ability able strong excellent good great skills skill knowledge " +
   "understanding including include required requirements preferred plus bonus responsibilities responsible candidate candidates " +
   "company join looking opportunity environment position please apply application salary benefits remote office hybrid full " +
   "time part day days week weeks month months level senior junior lead help across within ensure support build building new " +
   "well related relevant equivalent degree least etc you we our their they this that with and the for are will can " +
   // generic verbs / filler that showed up as "missing skills" in real job ads
   "clear familiarity familiar functions function maintain maintaining managers manager google proven track record ideally " +
   "develop developing design designing manage managing understand ensure ensuring drive driving deliver delivering collaborate " +
   "collaborating communicate communication excellent passion passionate motivated self fast paced dynamic world class own " +
   "ownership make making use using used want need needs who what why how when where about also other others like such must " +
   "should could would may might every each all any some more most best high highly key core great large small various multiple " +
   "solid deep hands detail details oriented attention problem problems solving solve solutions solution business businesses " +
   "customer customers product products stakeholders cross functional opportunities growth impact mission values culture equal " +
   "employer diverse diversity inclusion location based united states hours per annum competitive package offer offers").split(" "),
);

/** Lowercase tokens that can be skills: keeps short ones like "sql", "aws" and symbols like "c++", "c#", "node.js". */
function tokens(text: string): string[][] {
  // Phrases split at punctuation/line breaks so bigrams never span "Rust, Kafka".
  return text.toLowerCase().split(/[,;:()\n\r|•·/]+|\.\s/).map((chunk) =>
    (chunk.match(/[\p{L}\p{N}][\p{L}\p{N}+#.]*/gu) ?? [])
      .map((w) => w.replace(/\.+$/, ""))
      .filter((w) => (w.length >= 3 || /[+#]/.test(w) || /^(go|r|c|ai|ml|ui|ux|qa)$/.test(w)) && !JOB_STOP.has(w) && !/^\d+$/.test(w))
      .filter((w) => !STOP.has(w) || w === "learning"), // feed stopword list, but "machine learning" is a skill
  );
}

/** Ranked keywords: frequent unigrams + repeated bigrams (multiword skills like "machine learning"). Deterministic. */
export function keywords(text: string, maxUni = 30, maxBi = 10): string[] {
  const uni = new Map<string, number>();
  const bi = new Map<string, number>();
  for (const words of tokens(text)) {
    words.forEach((w, i) => {
      uni.set(w, (uni.get(w) ?? 0) + 1);
      if (i > 0) bi.set(`${words[i - 1]} ${w}`, (bi.get(`${words[i - 1]} ${w}`) ?? 0) + 1);
    });
  }
  const rank = (m: Map<string, number>, min: number, n: number) =>
    [...m].filter(([, c]) => c >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([w]) => w);
  return [...rank(bi, 2, maxBi), ...rank(uni, 1, maxUni)];
}

export function resumeText(r: Resume): string {
  return [
    r.headline, r.summary, r.skills.join(", "),
    ...r.experience.flatMap((e) => [e.title, e.company, ...e.bullets]),
    ...r.education.flatMap((e) => [e.degree, e.details]),
    ...r.projects.flatMap((p) => [p.name, ...p.bullets]),
    ...(r.certifications ?? []),
  ].join("\n");
}

/** Deterministic keyword match of a resume's text against job text (no LLM). */
export function scoreResume(resume: Resume, jobText: string): { score: number; matched: string[]; missing: string[] } {
  const wanted = keywords(jobText);
  const have = ` ${tokens(resumeText(resume)).map((ws) => ws.join(" ")).join(" | ")} `;
  const matched = wanted.filter((k) => have.includes(` ${k} `));
  const missing = wanted.filter((k) => !matched.includes(k));
  return { score: wanted.length ? Math.round((100 * matched.length) / wanted.length) : 0, matched, missing };
}

/** Keyword match of the resume against a job goal; or why it can't run (unknown goal, no resume, not a job goal). */
export async function matchResume(userId: string, goalId: string): Promise<{ score: number; matched: string[]; missing: string[] } | "no_goal" | "no_resume" | "not_job"> {
  const [goal] = await q<{ context: string | null }>(`SELECT context FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId]);
  if (!goal) return "no_goal";
  if (!goal.context?.trim()) return "not_job";
  const { resume } = await getResume(userId);
  if (!resume) return "no_resume";
  return scoreResume(resume, goal.context);
}

const ROLE_WORDS = new Set("engineer engineers developer developers backend frontend fullstack mid senior junior staff principal lead intern".split(" "));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Job keywords that name a skill/tool: written as a name somewhere in the job body (capitalized mid-sentence, an
 * acronym, or inner capitals like gRPC) or in the title line ("Backend Engineer (Go, Kubernetes)"), never role words.
 * The company line is skipped. A job text written all in lowercase keeps every keyword.
 * ponytail: a tool that only ever opens a sentence/bullet and isn't in the title is missed; a skills dictionary fixes that.
 */
export function skillTerms(jobText: string, kws: string[]): string[] {
  const lines = jobText.split("\n");
  const body = lines.length > 4 ? lines.slice(2).join("\n") : jobText;
  const named = (w: string) => [...body.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, "giu"))].some((m) => {
    const orig = m[0];
    if (/[A-Z]/.test(orig.slice(1))) return true;
    return /^[A-Z]/.test(orig) && !/(^|[.!?]\s+|\n\s*(?:[-•*]\s*)?)$/.test(body.slice(0, m.index));
  });
  const title = new Set((lines[0].match(/[A-Z][\p{L}\p{N}+#.]*/gu) ?? []).map((w) => w.toLowerCase()));
  const out = kws.filter((k) => k.split(" ").every((w) => !ROLE_WORDS.has(w)) && k.split(" ").some((w) => title.has(w) || named(w)));
  return out.length || /[A-Z]/.test(body) ? out : kws;
}

/** Every word of the resume, including names, dates and places: the reference a rewrite may not go beyond. */
export const resumeAllText = (r: Resume) =>
  [
    r.name, r.headline, r.location, r.summary, r.skills.join(", "),
    ...r.experience.flatMap((e) => [e.title, e.company, e.location, e.start, e.end, ...e.bullets]),
    ...r.education.flatMap((e) => [e.school, e.degree, e.start, e.end, e.details]),
    ...r.projects.flatMap((p) => [p.name, ...p.bullets]),
    ...(r.certifications ?? []),
  ].join("\n");

const WORD = /[\p{L}\p{N}][\p{L}\p{N}+#.]*/gu;
const words = (t: string) => (t.match(WORD) ?? []).map((w) => w.replace(/\.+$/, ""));

/**
 * Fabrication guard: the terms `after` introduces that `reference` (the user's own resume) never mentions — any new
 * number, any capitalized term (except an ordinary word opening a sentence), any job keyword (a tool/skill). [] = safe.
 */
export function introducedTerms(after: string, reference: string, jobKeywords: string[] = []): string[] {
  const ref = new Set(words(reference).map((w) => w.toLowerCase()));
  const refNums = new Set(reference.match(/\d+(?:\.\d+)?/g) ?? []);
  const jobWords = new Set(jobKeywords.flatMap((k) => k.split(" ")));
  const out: string[] = [];
  for (const m of after.matchAll(WORD)) {
    const w = m[0].replace(/\.+$/, "");
    const lw = w.toLowerCase();
    if (/\d/.test(w)) {
      if ((w.match(/\d+(?:\.\d+)?/g) ?? []).some((n) => !refNums.has(n))) out.push(w);
      continue;
    }
    if (ref.has(lw)) continue;
    const sentenceStart = /(^|[.!?:;\n]\s*|^\s*[-•*]\s*)$/.test(after.slice(0, m.index));
    const capitalized = /[A-Z]/.test(sentenceStart ? w.slice(1) : w);
    if (capitalized || jobWords.has(lw)) out.push(w);
  }
  return [...new Set(out)];
}
