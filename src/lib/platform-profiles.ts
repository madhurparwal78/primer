// LinkedIn / Indeed / Naukri profiles: storage, deterministic import + checks, and grounded rewrite suggestions (worker).
// Rules and sources: docs/PLATFORM-PROFILES.md. Nothing here scrapes any site.
import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { getProfile } from "@/lib/profile";
import { getResume, introducedTerms, resumeAllText } from "@/lib/resume";
import { parseMonth } from "@/lib/resume-checks";
import { groundText, PLACEHOLDER, strongestResult } from "@/lib/jobsearch/prep";
import { canonSkill, termPattern } from "@/lib/skills";
import { jobTerms, rankKeywords } from "@/lib/tailor";
import type { Platform, PlatformChecks, PlatformProfile, PlatformRewrite, Resume } from "@/lib/types";

export const PLATFORMS = ["linkedin", "indeed", "naukri"] as const satisfies readonly Platform[];
export const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);

/** Platform field limits (docs: LI-HEADLINE, LI-ABOUT, LI-EXPERIENCE, NK-HEADLINE, NK-SUMMARY). Indeed's are not published: ours. */
export const LIMITS: Record<Platform, { headline: number; headlineMin: number; about: number; role: number; skills: number }> = {
  linkedin: { headline: 220, headlineMin: 1, about: 2600, role: 2000, skills: 100 },
  naukri: { headline: 250, headlineMin: 50, about: 1000, role: 2000, skills: 50 },
  indeed: { headline: 100, headlineMin: 1, about: 2000, role: 2000, skills: 100 },
};

const str = (max: number) => z.string().trim().max(max);
/** PUT body. Over-limit text is accepted (up to ~2x) so checks can say so instead of the save failing. */
export const PlatformProfileInput = z.object({
  headline: str(500),
  about: str(6000),
  experience: z.array(z.object({ title: str(200), company: str(200), dates: str(100), description: str(5000) })).max(30),
  skills: z.array(str(100)).max(150),
  location: str(200),
  openToWork: z.boolean().nullable(),
  extras: z.record(z.string().trim().min(1).max(40), str(1000)).refine((r) => Object.keys(r).length <= 20, "at most 20 extras"),
});
export type PlatformProfileInput = z.infer<typeof PlatformProfileInput>;

export const emptyProfile = (platform: Platform): PlatformProfile =>
  ({ platform, headline: "", about: "", experience: [], skills: [], location: "", openToWork: null, extras: {}, updatedAt: new Date(0).toISOString() });

export async function getPlatformProfile(userId: string, platform: Platform): Promise<PlatformProfile | null> {
  const [row] = await q<{ data: PlatformProfile; updated_at: Date }>(
    `SELECT data, updated_at FROM platform_profiles WHERE user_id = $1 AND platform = $2`, [userId, platform]);
  return row ? { ...row.data, platform, updatedAt: row.updated_at.toISOString() } : null;
}

export async function savePlatformProfile(userId: string, platform: Platform, input: PlatformProfileInput): Promise<PlatformProfile> {
  const [row] = await q<{ updated_at: Date }>(
    `INSERT INTO platform_profiles (user_id, platform, data, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id, platform) DO UPDATE SET data = EXCLUDED.data, updated_at = now() RETURNING updated_at`,
    [userId, platform, JSON.stringify({ ...input, platform })]);
  return { ...input, platform, updatedAt: row.updated_at.toISOString() };
}

// ---------------------------------------------------------------------------------------------------------------
// Import: deterministic first (LinkedIn "Save to PDF" headings, "Label: value" pasted text), model only for leftovers.

const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const DATE_LINE = new RegExp(`^(?:${MONTH}\\s+)?(?:19|20)\\d{2}\\s*[-–]\\s*(?:(?:${MONTH}\\s+)?(?:19|20)\\d{2}|Present)(?:\\s*\\(.*\\))?$`, "i");
const DURATION = /^(?:\d+\s+years?(?:\s+\d+\s+months?)?|\d+\s+months?)$/i;
const PAGE = /^Page \d+ of \d+$/i;
const SIDEBAR = ["Contact", "Top Skills", "Languages", "Certifications", "Honors-Awards", "Publications", "Patents"];
const MAIN = ["Summary", "Experience", "Education"];

type Parsed = { profile: PlatformProfile; leftovers: string[]; warnings: string[]; linkedin: boolean };

/** Looks like LinkedIn's PDF export: its sidebar/main headings in order. */
export const isLinkedInExport = (lines: string[]) =>
  lines.includes("Contact") && (lines.includes("Experience") || lines.includes("Summary")) && lines.indexOf("Contact") < Math.max(lines.indexOf("Experience"), lines.indexOf("Summary"));

const sentenceLike = (l: string) => l.length > 70 || /[.!?]$/.test(l);
// ponytail: a location line = comma-separated places, "... Area", "Remote" or a country; a one-word city without a comma
// reads as a company/description line. Upgrade with a places list if real exports miss it.
const locationLike = (l: string) => l.length <= 70 && !sentenceLike(l) && (/,/.test(l) || /\b(Area|Remote|India|United States|United Kingdom|Region)\b/.test(l));
const personName = (l: string) => /^[\p{Lu}][\p{L}.'-]*(?:\s+[\p{Lu}][\p{L}.'-]*){1,3}$/u.test(l);

/** Join wrapped PDF lines: a line continues the previous one unless it starts a bullet or the previous ended a sentence. */
function unwrap(lines: string[]): string {
  const out: string[] = [];
  for (const l of lines) {
    const prev = out.at(-1);
    if (prev !== undefined && !/^[-•*▪●]\s/.test(l) && !/[.!?:]$/.test(prev)) out[out.length - 1] = `${prev} ${l}`;
    else out.push(l);
  }
  return out.join("\n");
}

/** LinkedIn "Save to PDF" text → profile. Pure. */
export function parseLinkedInExport(text: string, nameHint?: string): Parsed {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !PAGE.test(l));
  const p = emptyProfile("linkedin");
  const warnings: string[] = [];
  const leftovers: string[] = [];
  const firstMain = lines.findIndex((l) => MAIN.includes(l));
  const sideEnd = firstMain < 0 ? lines.length : firstMain;
  // Sidebar: heading → items until the next heading. The header block (name, headline, location) ends the last sidebar section.
  const sections: Record<string, string[]> = {};
  let cur: string | null = null;
  const pre: string[] = [];
  for (const l of lines.slice(0, sideEnd)) {
    if (SIDEBAR.includes(l)) sections[(cur = l)] = [];
    else if (cur) sections[cur].push(l);
    else pre.push(l);
  }
  leftovers.push(...pre);
  // Header block = the tail of the last sidebar section: [name, headline lines..., location].
  const lastKey = Object.keys(sections).at(-1);
  const tail = lastKey ? sections[lastKey] : [];
  let header: string[] = [];
  const locIdx = tail.length - 1;
  if (locIdx >= 1 && locationLike(tail[locIdx])) {
    // The resume's name when the export has it, else the closest name-like line above the headline.
    let nameIdx = nameHint?.trim() ? tail.findIndex((l, i) => i < locIdx - 1 && l.toLowerCase() === nameHint.trim().toLowerCase()) : -1;
    for (let i = locIdx - 2; nameIdx < 0 && i >= 0; i--) if (personName(tail[i])) nameIdx = i;
    if (nameIdx >= 0) {
      header = tail.splice(nameIdx);
      p.location = header.at(-1)!;
      p.headline = header.slice(1, -1).join(" ").slice(0, 500);
      p.extras.name = header[0];
    }
  }
  if (!header.length) warnings.push("Couldn't find your name, headline and location in the export: add them yourself.");
  const contact = sections.Contact ?? [];
  const url = contact.join(" ").match(/(?:www\.)?linkedin\.com\/in\/[\w%-]+/i)?.[0];
  if (url) p.extras.customUrl = `https://${url.replace(/^https?:\/\//, "").replace(/^(?!www\.)/, "www.")}`;
  p.skills = (sections["Top Skills"] ?? []).slice(0, 100);
  for (const [k, key] of [["Languages", "languages"], ["Certifications", "certifications"], ["Honors-Awards", "honors"], ["Publications", "publications"], ["Patents", "patents"]] as const) {
    if (sections[k]?.length) p.extras[key] = sections[k].join("; ").slice(0, 1000);
  }
  // Main column.
  const at = (h: string) => lines.indexOf(h, sideEnd);
  const end = (from: number) => { const n = lines.findIndex((l, i) => i > from && MAIN.includes(l)); return n < 0 ? lines.length : n; };
  const s = at("Summary");
  if (s >= 0) p.about = unwrap(lines.slice(s + 1, end(s))).slice(0, 6000);
  const e = at("Experience");
  if (e >= 0) p.experience = parseExperience(lines.slice(e + 1, end(e)), leftovers);
  else warnings.push("No Experience section found in the export.");
  warnings.push("LinkedIn's PDF lists only your top skills: add the rest of your Skills section yourself.");
  return { profile: p, leftovers, warnings, linkedin: true };
}

/**
 * Experience block: roles are anchored on their date lines; "Company / total duration / Title / dates" groups roles.
 * ponytail: a description whose last line is short and has no full stop reads as the next role's company; a layout
 * model (font sizes from pdf.js) fixes that if real exports hit it.
 */
function parseExperience(lines: string[], leftovers: string[]): PlatformProfile["experience"] {
  const dates = lines.map((l, i) => (DATE_LINE.test(l) ? i : -1)).filter((i) => i >= 1);
  const out: PlatformProfile["experience"] = [];
  let company = "";
  let from = 0; // first line not yet consumed
  dates.forEach((d, k) => {
    const title = lines[d - 1];
    const block = lines.slice(from, d - 1); // previous role's location/description + this role's company line(s)
    let desc = block;
    if (block.length && DURATION.test(block.at(-1)!) && block.length >= 2) { company = block.at(-2)!; desc = block.slice(0, -2); }
    else if (block.length && !sentenceLike(block.at(-1)!) && !(k > 0 && block.length === 1 && locationLike(block[0]) && from === dates[k - 1] + 1)) { company = block.at(-1)!; desc = block.slice(0, -1); }
    if (k === 0) leftovers.push(...desc);
    else appendDesc(out.at(-1)!, desc);
    out.push({ title, company, dates: lines[d], description: "" });
    from = d + 1;
  });
  if (!dates.length) leftovers.push(...lines);
  else appendDesc(out.at(-1)!, lines.slice(from));
  return out.slice(0, 30);
}

/** The lines after a role's date: an optional location line, then the description. */
function appendDesc(role: PlatformProfile["experience"][number], lines: string[]) {
  role.description = unwrap(lines.length && locationLike(lines[0]) ? lines.slice(1) : lines).slice(0, 5000);
}

const LABELS: [RegExp, (p: PlatformProfile, v: string) => void][] = [
  [/^(resume headline|headline|job title|desired job title)$/i, (p, v) => { p.headline ||= v; }],
  [/^(profile summary|summary|about)$/i, (p, v) => { p.about ||= v; }],
  [/^(key skills|it skills|skills|top skills)$/i, (p, v) => { p.skills.push(...v.split(/[,;|•]/).map((x) => x.trim()).filter(Boolean)); }],
  [/^(current location|location)$/i, (p, v) => { p.location ||= v; }],
  [/^current ctc$/i, (p, v) => { p.extras.currentCtc = v; }],
  [/^expected ctc$/i, (p, v) => { p.extras.expectedCtc = v; }],
  [/^notice period$/i, (p, v) => { p.extras.noticePeriod = v; }],
  [/^preferred locations?$/i, (p, v) => { p.extras.preferredLocations = v; }],
  [/^(total experience|work experience)$/i, (p, v) => { p.extras.totalExperience = v; }],
  [/^(current designation|designation)$/i, (p, v) => { p.extras.currentDesignation = v; }],
  [/^(current company|current organi[sz]ation)$/i, (p, v) => { p.extras.currentCompany = v; }],
];

/** Pasted text (Naukri/Indeed fields or anything else): "Label: value" lines and "Label" headings. Pure. */
export function parsePastedProfile(text: string, platform: Platform, nameHint?: string): Parsed {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (platform === "linkedin" && isLinkedInExport(lines)) return parseLinkedInExport(text, nameHint);
  const p = emptyProfile(platform);
  const leftovers: string[] = [];
  let heading: ((p: PlatformProfile, v: string) => void) | null = null;
  let buf: string[] = [];
  const flush = () => { if (heading && buf.length) heading(p, heading === LABELS[2][1] ? buf.join(", ") : unwrap(buf)); buf = []; };
  for (const l of lines) {
    const label = LABELS.find(([re]) => re.test(l.replace(/:$/, "")));
    const inline = l.match(/^([^:]{2,40}):\s*(.+)$/);
    const il = inline && LABELS.find(([re]) => re.test(inline[1].trim()));
    if (label) { flush(); heading = label[1]; }
    else if (il) { flush(); heading = null; il[1](p, inline![2].trim()); }
    else if (heading) buf.push(l.replace(/^[-•*▪●]\s*/, ""));
    else leftovers.push(l);
  }
  flush();
  p.skills = [...new Set(p.skills)].slice(0, 150);
  return { profile: p, leftovers, warnings: [], linkedin: false };
}

const s = z.string().nullable().optional();
const LeftoverSchema = z.object({
  headline: s, about: s, location: s,
  experience: z.array(z.object({ title: s, company: s, dates: s, description: s })).nullable().optional(),
  skills: z.array(z.string()).nullable().optional(),
});
const IMPORT_SYSTEM =
  "You copy profile text into JSON fields. Respond only with JSON matching the schema. Every value must be copied from the " +
  "given text: never add, guess, reword or improve anything. Leave a field empty when the text lacks it.";
export const leftoverPrompt = (platform: Platform, leftovers: string) =>
  `[[PLATFORM_IMPORT]]\nThis text is from the user's own ${platform} profile. Put it into: headline, about, location, ` +
  `experience [{title, company, dates, description}], skills. Copy text exactly.\n\nProfile text:\n"""\n${leftovers.slice(0, 6000)}\n"""`;

/** Merge the model's structuring of the leftovers into the deterministic draft: only empty fields, only words the text has. Pure. */
export function mergeLeftovers(p: PlatformProfile, out: z.infer<typeof LeftoverSchema>, text: string): { profile: PlatformProfile; dropped: number } {
  let dropped = 0;
  const vocab = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const keep = (v: string | null | undefined, max: number) => {
    const x = (v ?? "").replace(/[ \t]+/g, " ").trim();
    if (!x) return "";
    if ((x.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => !vocab.has(w))) { dropped++; return ""; }
    return x.slice(0, max);
  };
  const r = structuredClone(p);
  r.headline ||= keep(out.headline, 500);
  r.about ||= keep(out.about, 6000);
  r.location ||= keep(out.location, 200);
  if (!r.experience.length) {
    r.experience = (out.experience ?? []).map((e) => ({ title: keep(e.title, 200), company: keep(e.company, 200), dates: keep(e.dates, 100), description: keep(e.description, 5000) }))
      .filter((e) => e.title || e.company).slice(0, 30);
  }
  const skills = (out.skills ?? []).map((x) => keep(x, 100)).filter(Boolean);
  r.skills = [...new Set([...r.skills, ...skills])].slice(0, 150);
  return { profile: r, dropped };
}

export const IMPORT_FAILED = "Couldn't read your profile right now. Try again in a few minutes.";
/** Leftover text worth a model call: at least 2 lines / 80 characters outside every known section. */
const worthModel = (leftovers: string[]) => leftovers.length >= 2 && leftovers.join(" ").length >= 80;

/** Parse now; a ready draft when nothing is left over, else a queued model job for the leftovers (IMPORT_DAILY_CAP). */
export async function requestPlatformImport(userId: string, platform: Platform, text: string, nameHint?: string): Promise<{ id: string } | "daily_limit"> {
  const parsed = parsePastedProfile(text, platform, nameHint);
  const draft = JSON.stringify(parsed.profile);
  if (!worthModel(parsed.leftovers)) {
    const [{ id }] = await q<{ id: string }>(
      `INSERT INTO platform_profile_imports (user_id, platform, status, draft, warnings) VALUES ($1, $2, 'ready', $3, $4) RETURNING id`,
      [userId, platform, draft, parsed.warnings]);
    return { id };
  }
  return cappedJob({
    userId, table: "platform_profile_imports", cap: config.IMPORT_DAILY_CAP, queue: "platform-import", failMsg: IMPORT_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(
      `INSERT INTO platform_profile_imports (user_id, platform, text, draft, warnings) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [userId, platform, parsed.leftovers.join("\n"), draft, parsed.warnings])).rows[0].id,
  });
}

/** Worker: one model call over the leftovers; on failure the deterministic draft is still returned. Text is cleared. */
export async function runPlatformImport(id: string): Promise<void> {
  const [job] = await q<{ platform: Platform; text: string | null; draft: PlatformProfile; warnings: string[] }>(
    `UPDATE platform_profile_imports SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING platform, text, draft, warnings`, [id]);
  if (!job) return;
  let draft = job.draft;
  const warnings = [...job.warnings];
  try {
    const { output } = await llmObject(LeftoverSchema, IMPORT_SYSTEM, leftoverPrompt(job.platform, job.text ?? ""));
    const m = mergeLeftovers(draft, output, job.text ?? "");
    draft = m.profile;
    if (m.dropped) warnings.push(`${m.dropped} detail${m.dropped > 1 ? "s" : ""} that weren't in your text were left out.`);
  } catch (e) {
    console.warn(`[platform-import] ${id}: model failed, keeping the parsed sections:`, e);
    warnings.push("Some text outside the known sections wasn't read: check the draft before saving.");
  }
  await q(`UPDATE platform_profile_imports SET status = 'ready', draft = $2, warnings = $3, text = NULL, updated_at = now() WHERE id = $1`,
    [id, JSON.stringify(draft), warnings]);
}

// ---------------------------------------------------------------------------------------------------------------
// Checks (deterministic).

type Item = PlatformChecks["items"][number];
const SOFT = /^(communication( skills)?|leadership|team ?work|team player|problem[- ]solving|hard[- ]?working|time management|interpersonal( skills)?|self[- ]motivated|quick learner|adaptability|critical thinking|creativity|attention to detail)$/i;
const METRIC = /\d+(?:\.\d+)?\s*(%|x\b|k\b|\+)|[$€£₹]\s?\d|\b\d{2,}\b(?!\s*[-–]\s*\d)/i;
const has = (text: string, term: string) => termPattern(term).test(text);

/** Recruiter search terms for the target: role title, then the JD's top skill terms (or the resume's skills without a JD). */
export function targetTerms(resume: Resume | null, jobText: string | null, roleTitle: string | null): string[] {
  const terms: string[] = [];
  const title = (roleTitle ?? "").trim() || (jobText ?? "").split("\n").map((l) => l.trim()).find(Boolean)?.replace(/\s+(at|@|-|–|\|).*$/, "") || resume?.headline.split(/[|,]/)[0].trim() || "";
  if (title && title.length <= 60) terms.push(title.toLowerCase());
  if (jobText?.trim() && resume) terms.push(...rankKeywords(jobText, jobTerms(resume, jobText), []).slice(0, 12).map((k) => k.term));
  else if (resume) terms.push(...resume.skills.map(canonSkill).slice(0, 12));
  return [...new Set(terms)].filter(Boolean);
}

const normCompany = (c: string) => c.toLowerCase().replace(/\b(pvt|private|ltd|limited|inc|llc|llp|corp(oration)?|technologies|technology|solutions|india|co)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const normTitle = (t: string) => t.toLowerCase().replace(/\bsr\b\.?/g, "senior").replace(/\bjr\b\.?/g, "junior").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const splitDates = (d: string) => d.replace(/\(.*\)/, "").split(/\s+[-–]\s+|\s*[-–]\s*(?=[A-Za-z]|\d{4})/).map((x) => x.trim());

/** Titles, companies and dates on the profile vs the saved resume. Pure. */
export function consistency(p: PlatformProfile, r: Resume, now = new Date()): PlatformChecks["consistency"] {
  const out: PlatformChecks["consistency"] = [];
  const matched = new Set<number>();
  for (const e of p.experience) {
    const cands = r.experience.map((x, i) => ({ x, i })).filter(({ x }) => x.company && normCompany(x.company) === normCompany(e.company));
    if (!e.company.trim()) continue;
    if (!cands.length) { out.push({ field: "company", resume: "", profile: e.company, issue: `${e.company} is on your profile but not on your resume.` }); continue; }
    const same = cands.find(({ x }) => normTitle(x.title) === normTitle(e.title));
    const { x, i } = same ?? cands[0];
    matched.add(i);
    if (!same) out.push({ field: "title", resume: x.title, profile: e.title, issue: `Your title at ${e.company} differs: recruiters and background checks compare them.` });
    const [ps, pe] = splitDates(e.dates);
    const diff = (a?: string, b?: string) => { const ma = a ? parseMonth(a, now) : null; const mb = b ? parseMonth(b, now) : null; return ma !== null && mb !== null && Math.abs(ma - mb) > 1; };
    if (diff(ps, x.start) || diff(pe, x.end || "Present")) {
      out.push({ field: "dates", resume: `${x.start} - ${x.end || "Present"}`, profile: e.dates, issue: `Dates at ${e.company} differ by more than a month.` });
    }
  }
  r.experience.forEach((x, i) => {
    if (!matched.has(i) && x.company.trim() && !p.experience.some((e) => normCompany(e.company) === normCompany(x.company))) {
      out.push({ field: "company", resume: x.company, profile: "", issue: `${x.company} is on your resume but not on your profile.` });
    }
  });
  return out;
}

/** Deterministic profile checks for one platform. Pure (pass `now` for tests). */
export function platformChecks(p: PlatformProfile, opts: { resume: Resume | null; jobText?: string | null; roleTitle?: string | null; now?: Date }): PlatformChecks {
  const now = opts.now ?? new Date();
  const L = LIMITS[p.platform];
  const items: Item[] = [];
  const add = (id: string, label: string, status: Item["status"], why: string, fix = "") => items.push({ id, label, status, why, fix: status === "pass" ? "" : fix });
  const terms = targetTerms(opts.resume, opts.jobText ?? null, opts.roleTitle ?? null);
  const roleTerm = terms[0] ?? null;
  const skillTerms = terms.slice(1);
  const expText = p.experience.map((e) => `${e.title}\n${e.description}`).join("\n");
  const fields: [string, string][] = [["headline", p.headline], ["about", p.about], ["experience", expText], ["skills", p.skills.join(", ")],
    ["extras", Object.values(p.extras).join("\n")]];
  const searchKeywords = terms.map((term) => {
    const where = fields.filter(([, t]) => has(t, term)).map(([f]) => f);
    return { term, inProfile: where.length > 0, where };
  });
  const missingSkills = searchKeywords.filter((k) => k.term !== roleTerm && !k.inProfile).map((k) => k.term);
  const resumeText = opts.resume ? resumeAllText(opts.resume) : "";
  const evidencedMissing = missingSkills.filter((t) => resumeText && has(resumeText, t));
  const hl = p.headline.trim();

  // ---- headline (all platforms) ----
  const hlName = p.platform === "naukri" ? "Resume headline" : p.platform === "indeed" ? "Job title" : "Headline";
  const hlRule = p.platform === "naukri" ? "NK-HEADLINE" : p.platform === "indeed" ? "IN-TITLE" : "LI-HEADLINE";
  if (!hl) add("headline", hlName, "fail", `${hlRule}: recruiters see it first in search results.`, `Write a ${hlName.toLowerCase()} with your target title and 2-3 key skills.`);
  else if (hl.length > L.headline) add("headline", hlName, "fail", `${hlRule}: the limit is ${L.headline} characters; yours is ${hl.length}.`, `Cut it to ${L.headline} characters.`);
  else if (hl.length < L.headlineMin) add("headline", hlName, "fail", `${hlRule}: Naukri needs at least ${L.headlineMin} characters; yours is ${hl.length}.`, "Add your years of experience and 3-5 key skills.");
  else if (roleTerm && !has(hl, roleTerm)) add("headline", hlName, "warn", `${hlRule}, X-KEYWORDS: recruiters search the exact title "${roleTerm}".`, `Put "${roleTerm}" in it.`);
  else add("headline", hlName, "pass", `${hlRule}: present, within ${L.headline} characters${roleTerm ? ", names your target title" : ""}.`);
  if (p.platform === "linkedin" && hl && roleTerm && has(hl, roleTerm) && hl.toLowerCase().indexOf(roleTerm) > 60) {
    add("headline_front", "Title up front", "warn", "LI-HEADLINE-FRONT (weak evidence): search cards show only ~60-70 characters.", `Move "${roleTerm}" to the start.`);
  }

  // ---- about / summary ----
  const about = p.about.trim();
  const abRule = p.platform === "naukri" ? "NK-SUMMARY" : "LI-ABOUT";
  const abName = p.platform === "naukri" ? "Profile summary" : p.platform === "indeed" ? "Summary" : "About";
  if (!about) add("about", abName, p.platform === "indeed" ? "warn" : "fail", `${abRule}: it's searched for keywords and read when a recruiter opens your profile.`, "Write 3-4 lines: what you do, a real result with a number, your top skills.");
  else if (about.length > L.about) add("about", abName, "fail", `${abRule}: the limit is ${L.about} characters; yours is ${about.length}.`, `Cut it to ${L.about} characters.`);
  else {
    const opening = about.slice(0, 300);
    const kwEarly = terms.some((t) => has(opening, t));
    if (terms.length && !kwEarly) add("about", abName, "warn", `${abRule}: only the first ~300 characters show before "see more", and none of your target keywords is there.`, `Open with your role and ${terms.slice(0, 3).join(", ")}.`);
    else if (!METRIC.test(about)) add("about", abName, "warn", `${abRule}: no measurable result (weak evidence on its effect, but recruiters read it as proof).`, `Add one real result with its number from your resume, or "${PLACEHOLDER}".`);
    else add("about", abName, "pass", `${abRule}: within the limit, keywords early, has a measurable result.`);
  }

  // ---- experience ----
  const exRule = p.platform === "linkedin" ? "LI-EXPERIENCE" : p.platform === "naukri" ? "NK-CONSISTENT" : "IN-TITLE";
  if (!p.experience.length) add("experience", "Experience", "fail", `${exRule}: job titles feed recruiters' title filter.`, "Add your roles with title, company and dates.");
  else {
    const incomplete = p.experience.filter((e) => !e.title.trim() || !e.company.trim() || !e.dates.trim());
    const noDesc = p.experience.filter((e) => !e.description.trim());
    const long = p.experience.filter((e) => e.description.length > L.role);
    if (incomplete.length) add("experience", "Experience", "fail", `${exRule}: ${incomplete.length} role(s) miss a title, company or dates.`, "Fill in title, company and dates for every role.");
    else if (long.length) add("experience", "Experience", "fail", `${exRule}: role descriptions are limited to ${L.role} characters.`, "Shorten the long descriptions.");
    else if (p.platform === "linkedin" && noDesc.length) add("experience", "Experience", "warn", `${exRule}: descriptions are searched and highlighted; ${noDesc.length} role(s) have none.`, "Add 2-4 lines per role with the skills you used and a result.");
    else add("experience", "Experience", "pass", `${exRule}: every role has a title, company and dates.`);
  }

  // ---- skills ----
  const skRule = p.platform === "naukri" ? "NK-SKILLS" : p.platform === "linkedin" ? "LI-SKILLS" : "IN-TITLE";
  const soft = p.skills.filter((x) => SOFT.test(x.trim()));
  const min = p.platform === "naukri" ? 10 : 5;
  if (!p.skills.length) add("skills", "Skills", "fail", `${skRule}: recruiters filter on named skills.`, "Add the tools and skills from your resume.");
  else if (p.skills.length > L.skills) add("skills", "Skills", "fail", `${skRule}: at most ${L.skills} skills.`, `Remove ${p.skills.length - L.skills} of the least relevant.`);
  else if (evidencedMissing.length) add("skills", "Skills", "warn", `${skRule}, X-KEYWORDS: your resume shows ${evidencedMissing.slice(0, 5).join(", ")} but the profile never says so.`, `Add ${evidencedMissing.slice(0, 5).join(", ")}.`);
  else if (p.skills.length < min) add("skills", "Skills", "warn", `${skRule}: ${p.skills.length} skills; ${p.platform === "naukri" ? "15-30" : "5 or more"} specific ones match more searches.`, "Add more specific skills you can be interviewed on.");
  else if (soft.length) add("skills", "Skills", "warn", `${skRule}: recruiters search tools, not "${soft[0]}".`, `Replace ${soft.slice(0, 3).join(", ")} with specific skills.`);
  else add("skills", "Skills", "pass", `${skRule}: ${p.skills.length} specific skills.`);

  // ---- location ----
  const locRule = p.platform === "naukri" ? "NK-LOCATION" : p.platform === "indeed" ? "IN-LOCATION" : "LI-LOCATION";
  if (!p.location.trim() && !(p.platform === "naukri" && p.extras.preferredLocations?.trim())) add("location", "Location", "fail", `${locRule}: location is one of the first recruiter filters.`, "Set your city (and preferred locations).");
  else if (p.platform === "naukri" && !p.extras.preferredLocations?.trim()) add("location", "Preferred locations", "warn", `${locRule}: preferred locations are a Resdex filter.`, "Add preferred locations.");
  else add("location", "Location", "pass", `${locRule}: set.`);

  // ---- platform specifics ----
  if (p.platform === "linkedin") {
    add("open_to_work", "Open to Work", p.openToWork ? "pass" : "warn", "LI-OTW: Open to work is a LinkedIn Recruiter filter and spotlight.",
      "Turn on Open to Work with your target titles; choose \"Recruiters only\" if you're employed (no photo frame).");
    const url = p.extras.customUrl?.trim() ?? "";
    add("custom_url", "Custom URL", !url ? "warn" : /-[0-9a-f]{6,}\/?$|\d{5,}\/?$/i.test(url) ? "warn" : "pass", "LI-URL: a custom URL helps recruiters identify your profile.",
      "Set a custom URL with your name (Public profile settings → Edit your custom URL).");
    const photo = p.extras.photo?.trim().toLowerCase();
    if (photo !== undefined) add("photo", "Photo", /^(yes|true)$/.test(photo) ? "pass" : "warn", "LI-PHOTO: profiles with a photo can get up to 21x more views (LinkedIn Help).", "Add a clear, recent photo of yourself.");
  } else if (p.platform === "naukri") {
    const missing = [["currentCtc", "current CTC"], ["expectedCtc", "expected CTC"]].filter(([k]) => !p.extras[k]?.trim()).map(([, v]) => v);
    add("ctc", "CTC", missing.length ? "warn" : "pass", "NK-CTC: current and expected CTC are Resdex filters.", `Fill in ${missing.join(" and ")}.`);
    add("notice", "Notice period", p.extras.noticePeriod?.trim() ? "pass" : "fail", "NK-NOTICE: notice period is a hard filter; a blank one drops you from \"≤ 30 days\" searches.", "Set your notice period (or \"Serving notice\" with your last day).");
    const days = (now.getTime() - new Date(p.updatedAt).getTime()) / 86_400_000;
    add("fresh", "Recently updated", days > 14 ? "warn" : "pass", "NK-FRESH (weak evidence): recruiters often filter on recently updated profiles.", "Review and save your profile every 1-2 weeks while you're searching.");
  } else {
    const searchable = p.extras.searchable?.trim().toLowerCase();
    add("searchable", "Searchable", searchable === "yes" || searchable === "true" ? "pass" : searchable === "no" || searchable === "false" ? "fail" : "warn",
      "IN-SEARCHABLE: employers can only find you, or filter on Ready to work, when your resume is searchable.", "Set your Indeed resume/profile to searchable (\"Employers can find you\").");
    add("ready", "Ready to work", p.openToWork ? "pass" : "warn", "IN-READY: employers can filter on Ready to work.", "Turn on Ready to work if you can start soon (anyone searching, incl. your employer, can see it).");
  }

  // ---- consistency with the resume ----
  const cons = opts.resume ? consistency(p, opts.resume, now) : [];
  if (opts.resume) {
    add("consistency", "Matches your resume", cons.length ? "warn" : "pass", "X-CONSISTENT: titles, companies and dates must match your resume.",
      cons.length ? `Fix ${cons.length} mismatch${cons.length > 1 ? "es" : ""}: ${cons[0].issue}` : "");
  }

  const score = items.length ? Math.round((100 * items.reduce((n, i) => n + (i.status === "pass" ? 1 : i.status === "warn" ? 0.5 : 0), 0)) / items.length) : 0;
  return { score, items, searchKeywords, consistency: cons };
}

/** Checks for the user's saved profile (empty if none), with their resume, career profile and an optional job goal. */
export async function checksForPlatform(userId: string, platform: Platform, goalId: string | null): Promise<PlatformChecks | "no_goal"> {
  let jobText: string | null = null;
  if (goalId) {
    const [goal] = await q<{ context: string | null }>(`SELECT context FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId]);
    if (!goal) return "no_goal";
    jobText = goal.context;
  }
  const [profile, { resume }, career] = await Promise.all([getPlatformProfile(userId, platform), getResume(userId), getProfile(userId)]);
  return platformChecks(profile ?? { ...emptyProfile(platform), updatedAt: new Date().toISOString() }, { resume, jobText, roleTitle: career?.roleTitle ?? null });
}

// ---------------------------------------------------------------------------------------------------------------
// Rewrite suggestions (worker, one LLM call, grounded like apply prep).

export const REWRITE_FAILED = "Couldn't write suggestions right now. Try again in a few minutes.";
const RewriteSchema = z.object({
  headlines: z.array(z.string()).optional(),
  about: z.string().optional(),
  experience: z.array(z.object({ index: z.number(), after: z.string() })).optional(),
  skillsAdd: z.array(z.string()).optional(),
  skillsOrder: z.array(z.string()).optional(),
  naukri: z.object({ resumeHeadline: z.string().optional(), keySkills: z.array(z.string()).optional(), profileSummary: z.string().optional() }).nullable().optional(),
});
type RewriteOut = z.infer<typeof RewriteSchema>;
const REWRITE_SYSTEM =
  "You improve a job seeker's own job-platform profile so recruiters find it. Respond only with JSON matching the schema. " +
  "Use ONLY facts from their resume and current profile: never invent employers, titles, dates, numbers, tools, skills or achievements.";

export type RewriteInput = { platform: Platform; profile: PlatformProfile; resume: Resume; jobText: string | null; roleTitle: string | null };

/** Everything the user's own material says: the only facts a rewrite may use. */
const profileText = (p: PlatformProfile) =>
  [p.headline, p.about, p.location, ...p.skills, ...p.experience.flatMap((e) => [e.title, e.company, e.dates, e.description]), ...Object.values(p.extras)].join("\n");
// Words a profile line may use without the resume having them (not facts).
const PROFILE_WORDS = "I I'm I've I'd My Let's Open Reach Feel Connect Message DM Happy Currently Previously Hi Hello LinkedIn Naukri Indeed";

export function rewritePrompt(i: RewriteInput): string {
  const L = LIMITS[i.platform];
  const terms = targetTerms(i.resume, i.jobText, i.roleTitle);
  const best = strongestResult(i.resume, i.jobText ?? terms.join(" "));
  return (
    `[[PROFILE_REWRITE platform=${i.platform}]]\nTarget role: ${i.roleTitle || terms[0] || "(not set)"}\n` +
    `Recruiter search terms for the target, most important first: ${terms.join(", ") || "(none)"}\n` +
    (i.jobText ? `Target job description:\n"""\n${i.jobText.slice(0, 2500)}\n"""\n` : "") +
    `Resume:\n"""\n${resumeAllText(i.resume).slice(0, 4000)}\n"""\nCurrent ${i.platform} profile:\nHeadline: ${i.profile.headline}\nAbout: ${i.profile.about.slice(0, 2000)}\n` +
    `Skills: ${i.profile.skills.join(", ")}\n` + i.profile.experience.map((e, k) => `E${k}: ${e.title} at ${e.company} (${e.dates}): ${e.description.slice(0, 600)}`).join("\n") + `\n\n` +
    `Write, using ONLY facts from the resume and profile (search terms the resume doesn't support must NOT be claimed):\n` +
    `1. headlines: 3 different headlines, each at most ${L.headline} characters, target title first, then 2-5 search terms the resume supports.\n` +
    `2. about: first person, at most ${L.about} characters. Open with a hook (role + what you do), then proof: real results with their numbers exactly as the resume writes them` +
    (best ? ` (e.g. "${best}")` : "") + `, then the key skills, then a one-line call to action. Use "${PLACEHOLDER}" where a detail would help but the resume lacks it.\n` +
    `3. experience: for roles E0..En, a better description (at most ${L.role} characters) as [{index, after}], only facts from that role.\n` +
    `4. skillsAdd: skills the resume shows that the profile lacks; skillsOrder: the profile's skills ordered by relevance to the target.\n` +
    (i.platform === "naukri" ? `5. naukri: {resumeHeadline (50-250 characters), keySkills (15-30 skills the resume shows), profileSummary (3-4 lines, at most 1000 characters)}.\n` : "")
  );
}

const clean = (t: string) => t.replace(/\s+/g, " ").trim();
/** Cut at the last sentence end within `max` (no half sentences). */
const fit = (t: string, max: number) => {
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return (end > 0 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "")).trim();
};

/** Pure: guard the model's output into suggestions. Exported for tests. */
export function buildRewrite(i: RewriteInput, out: RewriteOut): { result: PlatformRewrite; dropped: number } {
  const L = LIMITS[i.platform];
  const ref = `${resumeAllText(i.resume)}\n${profileText(i.profile)}\n${PROFILE_WORDS}`;
  const resumeRef = resumeAllText(i.resume);
  const jobKw = i.jobText ? jobTerms(i.resume, i.jobText).map((t) => t.term) : [];
  let dropped = 0;
  const grounded = (t: string) => !introducedTerms(t.replaceAll(PLACEHOLDER, ""), ref, jobKw).length;
  const evidenced = (skill: string) => !!skill.trim() && has(resumeRef, skill.trim()) && grounded(skill);

  // Headlines: grounded, within the limit, distinct; topped up with deterministic ones built from the resume.
  const headlines: string[] = [];
  const pushHl = (h: string, counts = true) => {
    const x = clean(h);
    const ok = x.length >= L.headlineMin && x.length <= L.headline && grounded(x);
    if (!ok && counts) dropped++;
    if (ok && !headlines.some((y) => y.toLowerCase() === x.toLowerCase())) headlines.push(x);
  };
  for (const h of out.headlines ?? []) pushHl(h);
  for (const h of fallbackHeadlines(i)) { if (headlines.length >= 3) break; pushHl(h, false); }

  // About: drop ungrounded sentences, fit the limit, make sure a real result is in it.
  const ab = groundText(out.about ?? "", ref);
  dropped += ab.dropped;
  let about = ab.text;
  const best = strongestResult(i.resume, i.jobText ?? "");
  if (best && !(best.match(/\d+(?:\.\d+)?/g) ?? []).every((n) => about.includes(n))) {
    const proof = `One result I'm proud of: ${best.charAt(0).toLowerCase()}${best.slice(1).replace(/[.;\s]+$/, "")}.`;
    const paras = about.split(/\n\n+/).filter(Boolean);
    about = [...paras.slice(0, 1), proof, ...paras.slice(1)].join("\n\n");
  }
  about = fit(about, L.about);

  const experience: PlatformRewrite["experience"] = [];
  for (const e of out.experience ?? []) {
    const role = i.profile.experience[e.index];
    if (!role || experience.some((x) => x.index === e.index)) continue;
    const g = groundText(e.after, ref);
    dropped += g.dropped;
    const after = fit(g.text, L.role);
    if (after && after !== role.description.trim()) experience.push({ index: e.index, before: role.description, after });
  }

  const inProfile = new Set(i.profile.skills.map(canonSkill));
  const addRaw = [...(out.skillsAdd ?? []), ...i.resume.skills];
  const add = [...new Set(addRaw.map(clean).filter((x) => {
    if (inProfile.has(canonSkill(x))) return false;
    if (!evidenced(x)) { if ((out.skillsAdd ?? []).includes(x)) dropped++; return false; }
    return true;
  }))].slice(0, Math.max(0, L.skills - i.profile.skills.length));
  const known = new Map([...i.profile.skills, ...add].map((x) => [x.toLowerCase(), x]));
  const reorder = [...new Set((out.skillsOrder ?? []).map((x) => known.get(clean(x).toLowerCase())).filter((x): x is string => !!x))];
  for (const x of known.values()) if (!reorder.includes(x)) reorder.push(x);

  const result: PlatformRewrite = { headlines: headlines.slice(0, 3), about, experience, skills: { add, reorder } };
  if (i.platform === "naukri") {
    const n = out.naukri ?? {};
    const rh = clean(n.resumeHeadline ?? "");
    const rhOk = rh.length >= 50 && rh.length <= 250 && grounded(rh);
    if (rh && !rhOk) dropped++;
    const ps = groundText(n.profileSummary ?? "", ref);
    dropped += ps.dropped;
    const keySkills = [...new Set([...(n.keySkills ?? []), ...reorder].map(clean).filter((x) => x && !SOFT.test(x) && (evidenced(x) || i.profile.skills.includes(x))))].slice(0, 30);
    result.naukri = { resumeHeadline: rhOk ? rh : headlines[0] ?? "", keySkills, profileSummary: fit(ps.text || about, 1000) };
  }
  return { result, dropped };
}

/** Headlines built only from resume fields (title, company, evidenced target skills): always grounded. */
export function fallbackHeadlines(i: RewriteInput): string[] {
  const L = LIMITS[i.platform];
  const cur = i.resume.experience.find((e) => !e.end.trim() || /present|current/i.test(e.end)) ?? i.resume.experience[0];
  const title = cur?.title.trim() || i.resume.headline.split(/[|,]/)[0].trim() || i.profile.headline.split(/[|,]/)[0].trim();
  const resumeRef = resumeAllText(i.resume);
  const skills = [...targetTerms(i.resume, i.jobText, null).slice(1).filter((t) => has(resumeRef, t)).map((t) => i.resume.skills.find((x) => canonSkill(x) === t) ?? termPattern(t).exec(resumeRef)?.[0] ?? t), ...i.resume.skills];
  const uniq = [...new Set(skills.map((x) => x.trim()).filter(Boolean))];
  if (!title) return [];
  const make = (h: string) => fit(h, L.headline);
  return [
    make(`${title} | ${uniq.slice(0, 4).join(", ")}`),
    cur?.company ? make(`${title} at ${cur.company} | ${uniq.slice(0, 3).join(" · ")}`) : "",
    make(`${title} | ${uniq.slice(0, 8).join(" | ")}`),
    make(`${title} | ${uniq.slice(4, 10).join(", ") || uniq.join(", ")}`),
  ].map((h) => h.replace(/\s*\|\s*$/, "")).filter((h) => h.length >= L.headlineMin);
}

/** Queue a rewrite (snapshot of profile + resume + job text), within PROFILE_REWRITE_DAILY_CAP. An active one is reused. */
export async function requestRewrite(userId: string, platform: Platform, goalId: string | null, input: RewriteInput): Promise<{ id: string } | "daily_limit"> {
  const [active] = await q<{ id: string }>(
    `SELECT id FROM platform_profile_rewrites WHERE user_id = $1 AND platform = $2 AND status IN ('queued', 'running')`, [userId, platform]);
  if (active) return { id: active.id };
  return cappedJob({
    userId, table: "platform_profile_rewrites", cap: config.PROFILE_REWRITE_DAILY_CAP, queue: "profile-rewrite", failMsg: REWRITE_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(
      `INSERT INTO platform_profile_rewrites (user_id, platform, goal_id, input) VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, platform, goalId, JSON.stringify(input)])).rows[0].id,
  });
}

/** Worker job: one guarded LLM call. A duplicate delivery (row no longer queued) is a no-op. */
export async function runRewrite(id: string): Promise<void> {
  const [job] = await q<{ input: RewriteInput }>(
    `UPDATE platform_profile_rewrites SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING input`, [id]);
  if (!job) return;
  try {
    const { output } = await llmObject(RewriteSchema, REWRITE_SYSTEM, rewritePrompt(job.input));
    const { result, dropped } = buildRewrite(job.input, output);
    console.log(`[profile-rewrite] ${id}: ${result.headlines.length} headlines, ${result.experience.length} roles, dropped ${dropped} ungrounded`);
    await q(`UPDATE platform_profile_rewrites SET status = 'ready', result = $2, input = '{}'::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(result)]);
  } catch (e) {
    console.error(`[profile-rewrite] ${id} failed:`, e);
    await q(`UPDATE platform_profile_rewrites SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [id, REWRITE_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}
