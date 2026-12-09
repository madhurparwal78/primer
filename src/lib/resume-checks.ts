// Honest, deterministic resume checks (no LLM, no fake "ATS score"): parse safety, the ~7-second skim, length by level,
// India/global norms, knock-out risks and the recruiter search match. See docs/HIRING-STRATEGY.md.
import { q } from "@/lib/db";
import { getProfile } from "@/lib/profile";
import { getResume, resumeAllText } from "@/lib/resume";
import { skillMatch } from "@/lib/jobsearch/search";
import type { CareerLevel, Region, Resume, ResumeChecks } from "@/lib/types";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PRESENT = /^(present|current|now|today|ongoing|till date|to date)$/i;
const monthIndex = (d: Date) => d.getFullYear() * 12 + d.getMonth();

/** "Jan 2020 – Present", "2019 — 2021", "Mar 2020 to current", "2018 till now" → [start, end] (end "" if none). Keeps "2020-03". */
export function splitRange(d: string): [string, string] {
  const [start = "", end = ""] = d.replace(/\(.*?\)/g, "").split(/\s+[-–—]\s+|\s*[–—]\s*|\s*-\s*(?=[A-Za-z]|\d{4})|\s+(?:to|till|until)\s+/i).map((x) => x.trim());
  return [start, end];
}

/** "Jan 2020" / "January 2020" / "2020-01" / "01/2020" / "2020" / "Present" → months since year 0; null if unreadable. */
export function parseMonth(s: string, now = new Date()): number | null {
  const t = s.trim();
  if (PRESENT.test(t)) return monthIndex(now);
  const year = t.match(/\b(19|20)\d{2}\b/)?.[0];
  if (!year) return null;
  const name = MONTHS.findIndex((m) => new RegExp(`\\b${m}`, "i").test(t));
  const num = t.match(/^(\d{4})[-/.](\d{1,2})\b/)?.[2] ?? t.match(/^(\d{1,2})[-/.]\d{4}\b/)?.[1];
  const month = name >= 0 ? name : num ? Math.min(11, Math.max(0, Number(num) - 1)) : 0;
  return Number(year) * 12 + month;
}

const label = (m: number) => `${MONTHS[m % 12][0].toUpperCase()}${MONTHS[m % 12].slice(1)} ${Math.floor(m / 12)}`;

/** Experience periods (start..end, merged when they overlap), oldest first. Entries without a readable start are skipped. */
function periods(r: Resume, now: Date): [number, number][] {
  return merge(r.experience.flatMap((e) => {
    const s = parseMonth(e.start, now);
    const end = e.end.trim() ? parseMonth(e.end, now) : monthIndex(now);
    return s === null || end === null ? [] : [[s, Math.max(s, end)] as [number, number]];
  }));
}

/** Education periods, clamped to now (a future end = still studying). No start: assume a 4-year course. */
function studyPeriods(r: Resume, now: Date): [number, number][] {
  return r.education.flatMap((e) => {
    const end = e.end.trim() ? parseMonth(e.end, now) : null;
    if (end === null) return [];
    const s = parseMonth(e.start, now) ?? end - 48;
    return [[Math.min(s, monthIndex(now)), Math.min(Math.max(s, end), monthIndex(now))] as [number, number]];
  });
}

function merge(xs: [number, number][]): [number, number][] {
  const ps = [...xs].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const p of ps) {
    const last = out.at(-1);
    if (last && p[0] <= last[1] + 1) last[1] = Math.max(last[1], p[1]);
    else out.push([...p]);
  }
  return out;
}

/** Years of experience the resume's dates show (overlaps counted once). */
export const yearsFromResume = (r: Resume, now = new Date()) =>
  Math.round((periods(r, now).reduce((n, [s, e]) => n + e - s, 0) / 12) * 10) / 10;

/** The JD's stated minimum years of experience ("3+ years of experience", "minimum 5 years", "2-4 yrs"); smallest stated. */
export function jdMinYears(job: string): number | null {
  const mins = [...job.matchAll(/(?:minimum|at least|min\.?)?\s*(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?\+?\s*(?:years?|yrs?)\b([^.\n]{0,40})/gi)]
    .filter((m) => /experience|exp\b|industry|professional|relevant/i.test(m[2]) || /minimum|at least|min/i.test(m[0]))
    .map((m) => Number(m[1])).filter((n) => n > 0 && n <= 30);
  return mins.length ? Math.min(...mins) : null;
}

// ponytail: ~95 chars per line and 50 lines per page approximate a single-column 10-11pt template; calibrate if the
// print view changes.
const CHARS_PER_LINE = 95;
const LINES_PER_PAGE = 50;
const lines = (s: string) => (s.trim() ? Math.ceil(s.length / CHARS_PER_LINE) : 0);

export function estimatePages(r: Resume): number {
  const n = 3 + lines(r.headline) + lines(r.summary) + (r.summary.trim() ? 2 : 0) +
    (r.experience.length ? 2 : 0) + r.experience.reduce((s, e) => s + 2 + e.bullets.reduce((b, x) => b + lines(x), 0), 0) +
    (r.education.length ? 2 : 0) + r.education.reduce((s, e) => s + 1 + lines(e.details), 0) +
    (r.skills.length ? 2 + lines(r.skills.join(", ")) : 0) +
    (r.projects.length ? 2 : 0) + r.projects.reduce((s, p) => s + 1 + p.bullets.reduce((b, x) => b + lines(x), 0), 0);
  return Math.round((n / LINES_PER_PAGE) * 10) / 10;
}

/**
 * THE recruiter search match (0-100): weighted share of the job's skills the resume shows (skillMatch coverage). Used by
 * /resume checks and apply prep so the same resume + job text always shows the same number.
 */
export function recruiterSearchMatch(r: Resume, jobText: string): { score: number; matched: string[]; missing: string[] } {
  const m = skillMatch(r, jobText);
  return { score: Math.round(100 * (m.coverage ?? 0)), matched: m.matched.map((t) => t.term), missing: m.missing };
}

const RECOMMENDED: Record<CareerLevel, ResumeChecks["length"]["recommended"]> = { fresher: "1", mid: "1-2", senior: "1-2", staff: "2", manager: "2" };
// Emoji, dingbats, geometric shapes, box drawing and private-use icon-font glyphs: parsers drop or garble them.
const SYMBOLS = /[\p{Extended_Pictographic}\u2500-\u27BF\uE000-\uF8FF]/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const WORK_AUTH = /authori[sz]ed to work|work authori[sz]ation|right to work|work permit|visa|citizen|permanent resident|green card|no sponsorship|sponsorship/i;

/** Current role: an entry ending "Present"/blank, else the latest start, else the first. */
function currentRole(r: Resume, now: Date) {
  const open = r.experience.find((e) => !e.end.trim() || PRESENT.test(e.end.trim()));
  if (open) return open;
  return [...r.experience].sort((a, b) => (parseMonth(b.start, now) ?? -1) - (parseMonth(a.start, now) ?? -1))[0];
}

export function resumeChecks(r: Resume, opts: { level: CareerLevel; region: Region; yearsExperience?: number | null; jobText?: string | null; now?: Date }): ResumeChecks {
  const now = opts.now ?? new Date();
  const all = [resumeAllText(r), r.email, r.phone, ...r.links.map((l) => l.label)].join("\n");
  const job = opts.jobText?.trim() || null;

  // ---- parse safety: Primer's template is single-column text, so only content can trip a parser ----
  const parse: string[] = [];
  const texts = [r.summary, ...r.experience.flatMap((e) => e.bullets), ...r.projects.flatMap((p) => p.bullets), ...r.education.map((e) => e.details)];
  if (texts.some((t) => (t.match(/\|/g)?.length ?? 0) >= 2 || /\t/.test(t))) parse.push("Pipes or tabs used as columns: parsers read tables out of order. Write plain sentences.");
  if (texts.some((t) => t.length > 300)) parse.push("Some lines run past 300 characters: split long bullets so each states one result.");
  if (SYMBOLS.test(all)) parse.push("Icons, emoji or special symbols found: parsers drop or garble them. Use plain text.");
  if (!r.experience.length && !r.projects.length) parse.push("No Experience or Projects section.");
  if (!r.education.length) parse.push("No Education section.");
  if (!r.skills.length) parse.push("No Skills section.");
  if (!r.name.trim()) parse.push("Name is missing.");
  if (!r.email.trim()) parse.push("Email is missing.");
  else if (!EMAIL.test(r.email.trim())) parse.push("Email doesn't look like a valid address.");
  const digits = r.phone.replace(/\D/g, "").length;
  if (r.phone.trim() && (digits < 7 || digits > 15 || /[^\d\s+().-]/.test(r.phone))) parse.push("Phone number looks garbled: use digits, spaces, + and - only.");

  // ---- the ~7-second skim: name, current title + company + dates, previous role, education ----
  const skim: string[] = [];
  const cur = currentRole(r, now);
  const prev = cur && r.experience.filter((e) => e !== cur).sort((a, b) => (parseMonth(b.start, now) ?? -1) - (parseMonth(a.start, now) ?? -1))[0];
  const role = (e: Resume["experience"][number]) =>
    [e.title.trim(), e.company.trim() && `at ${e.company.trim()}`, (e.start.trim() || e.end.trim()) && `(${[e.start.trim(), e.end.trim() || "Present"].filter(Boolean).join(" - ")})`].filter(Boolean).join(" ");
  const edu = r.education[0];
  const topThird = [
    r.name.trim(), r.headline.trim(), cur && role(cur), prev && role(prev),
    edu && [edu.degree.trim(), edu.school.trim()].filter(Boolean).join(", ") + (edu.end.trim() ? ` (${edu.end.trim()})` : ""),
  ].filter(Boolean).join("\n");
  if (!r.name.trim()) skim.push("Name missing");
  if (!r.phone.trim()) skim.push("Phone number missing: recruiters call shortlisted candidates");
  if (cur) {
    if (!cur.title.trim()) skim.push("Current title missing");
    if (!cur.company.trim()) skim.push("Current company missing");
    if (!cur.start.trim()) skim.push("No dates on your current role");
    else if (parseMonth(cur.start, now) === null) skim.push("Current role's start date is unreadable: use a month and year (e.g. Jan 2024)");
  } else if (opts.level !== "fresher") skim.push("No current or recent role");
  if (r.experience.some((e) => e !== cur && !e.start.trim() && !e.end.trim())) skim.push("Some roles have no dates");
  if (!edu) skim.push("Education missing");
  if (!r.headline.trim() && !cur) skim.push("No headline: add the role you're targeting");

  // ---- length by level ----
  const estimatedPages = estimatePages(r);
  const recommended = RECOMMENDED[opts.level];
  const length = { estimatedPages, recommended, ok: estimatedPages <= (recommended === "1" ? 1 : 2) };

  // ---- India / global norms ----
  const regional: string[] = [];
  const has = (re: RegExp) => re.test(all);
  const ctc = has(/\b(ctc|current ctc|expected ctc|lpa|salary expectations?|expected salary)\b/i);
  const notice = has(/\bnotice period\b/i);
  if (opts.region === "india") {
    if (ctc || notice) regional.push("Notice period and CTC belong in your Naukri profile fields (recruiters filter on them there), not on the resume.");
  } else {
    if (has(/\b(date of birth|d\.?o\.?b\.?|birth ?date)\b/i)) regional.push("Remove your date of birth: resumes for global roles leave out age.");
    if (has(/\b(marital status|married|unmarried)\b/i)) regional.push("Remove marital status: resumes for global roles leave out personal details.");
    if (has(/\b(photo|photograph)\b/i)) regional.push("Leave out a photo: resumes for global roles in the US/UK usually don't include one.");
    if (ctc) regional.push("Remove CTC or salary details: discuss pay with the recruiter, not on the resume.");
    if (has(/\b(father'?s name|religion|nationality|gender|caste)\s*[:\-]/i)) regional.push("Remove personal details (father's name, religion, nationality, gender): not expected on resumes for global roles.");
  }

  // ---- knock-out risks ----
  const knockouts: ResumeChecks["knockouts"] = [];
  // Gaps over work + education: time in study is not a gap, and a current student has none. Freshers skip gap checks.
  const work = periods(r, now);
  // Study that ended before the first job is not a gap.
  const ps = opts.level === "fresher" || !work.length ? [] : merge([...work, ...studyPeriods(r, now).filter((p) => p[1] >= work[0][0])]);
  for (let i = 1; i < ps.length; i++) {
    const gap = ps[i][0] - ps[i - 1][1];
    if (gap > 6) knockouts.push({ issue: `Employment gap of ${gap} months (${label(ps[i - 1][1])} to ${label(ps[i][0])}): add a one-line reason (study, caregiving, a project).`, severity: gap > 12 ? "high" : "medium" });
  }
  const idle = ps.length ? monthIndex(now) - ps.at(-1)![1] : 0;
  if (idle > 6) knockouts.push({ issue: `No role for the last ${idle} months: say what you've been doing (study, projects, freelance).`, severity: idle > 12 ? "high" : "medium" });
  if (opts.region === "global") {
    if (!r.location.trim()) knockouts.push({ issue: "No location: recruiters filter global roles by city and country.", severity: "medium" });
    if (!WORK_AUTH.test(all)) {
      knockouts.push({ issue: "No work authorization statement (e.g. \"Authorized to work in the UK, no sponsorship needed\").", severity: job && WORK_AUTH.test(job) ? "high" : "low" });
    }
  }
  const min = job ? jdMinYears(job) : null;
  const yoe = opts.yearsExperience ?? yearsFromResume(r, now);
  if (min !== null && yoe < min) knockouts.push({ issue: `The job asks for at least ${min} years of experience; you show about ${yoe}.`, severity: min - yoe >= 2 ? "high" : "medium" });

  // ---- recruiter search match: the job search's skill matcher against the goal's job text ----
  const searchMatch = job ? recruiterSearchMatch(r, job) : null;

  return { parseSafety: { ok: !parse.length, issues: parse }, skim: { topThird, issues: skim }, length, regional: { issues: regional }, knockouts, searchMatch };
}

/** Nothing to check yet: no experience, education, skills, projects or summary. */
export const isEmptyResume = (r: Resume) =>
  !r.experience.length && !r.education.length && !r.skills.length && !r.projects.length && !r.summary.trim();
/** 200 empty state (not a 404): the page shows how to start instead of an error. */
export const EMPTY_CHECKS: ResumeChecks = {
  empty: true, message: "Add or import your resume to run these checks.",
  parseSafety: { ok: true, issues: [] }, skim: { topThird: "", issues: [] }, length: { estimatedPages: 0, recommended: "1", ok: true },
  regional: { issues: [] }, knockouts: [], searchMatch: null,
};

/** Checks for the user's resume, with their profile (default mid/global) and an optional job goal's text. */
export async function checksFor(userId: string, goalId: string | null): Promise<ResumeChecks | "no_goal"> {
  let jobText: string | null = null;
  if (goalId) {
    const [goal] = await q<{ context: string | null }>(`SELECT context FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId]);
    if (!goal) return "no_goal";
    jobText = goal.context;
  }
  const [{ resume }, profile] = await Promise.all([getResume(userId), getProfile(userId)]);
  if (!resume || isEmptyResume(resume)) return EMPTY_CHECKS;
  return resumeChecks(resume, { level: profile?.level ?? "mid", region: profile?.region ?? "global", yearsExperience: profile?.yearsExperience, jobText });
}
