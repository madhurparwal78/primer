// The user's platform profiles (any entry of the registry in platforms.ts): storage, deterministic import + checks, and
// grounded rewrite suggestions (worker). Everything platform-specific is registry data. Rules and sources:
// docs/PLATFORM-PROFILES.md. Nothing here scrapes any site.
import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { defineJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { getProfile } from "@/lib/profile";
import { getResume, resumeAllText } from "@/lib/resume";
import { parseMonth, splitRange } from "@/lib/resume-checks";
import { strongestResult } from "@/lib/jobsearch/prep";
import { canonSkill, termPattern } from "@/lib/skills";
import { plural } from "@/lib/text";
import { jobTerms, rankKeywords } from "@/lib/tailor";
import type { Platform, PlatformChecks, PlatformProfile, PlatformRewrite, Resume } from "@/lib/types";
import { groundText, isGrounded, PLACEHOLDER } from "@/lib/grounding";
import { fieldSpec, PLATFORMS, type Check, type FieldSpec, type Rule } from "@/lib/platforms";

export { isPlatform } from "@/lib/platforms";

/** Limits a rewrite must respect, from the entry's fields (0 = the platform has no such field). */
export function limits(id: Platform) {
  const f = (k: string) => fieldSpec(id, k);
  return { headline: f("headline")?.maxLen ?? 220, headlineMin: f("headline")?.minLen ?? 1, about: f("about")?.maxLen ?? 0, role: f("experience")?.maxLen ?? 2000, skills: f("skills")?.maxItems ?? 0 };
}

const str = (max: number) => z.string().trim().max(max);
/** PUT body: hard caps here; the platform's own field limits are enforced on save by overLimits (400 naming the fields). */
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

/** Fields over the platform's declared limits: maxLen characters (experience: each role's description), maxItems list size. Pure. */
type Over = { key: string; label: string; max: number; unit: "characters" | "items" };
export function overLimits(platform: Platform, p: PlatformProfileInput): Over[] {
  return PLATFORMS[platform].fields.flatMap((f): Over[] => {
    const v = CORE.has(f.key) ? p[f.key as keyof PlatformProfileInput] : p.extras[f.key];
    if (Array.isArray(v) && f.key !== "experience") return f.maxItems !== undefined && v.length > f.maxItems ? [{ key: f.key, label: f.label, max: f.maxItems, unit: "items" }] : [];
    const long = f.key === "experience" ? p.experience.some((e) => e.description.length > f.maxLen!) : typeof v === "string" && v.length > f.maxLen!;
    return f.maxLen !== undefined && long ? [{ key: f.key, label: f.label, max: f.maxLen, unit: "characters" }] : [];
  });
}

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
const DATE_LINE = new RegExp(`^(?:${MONTH}\\s+)?(?:19|20)\\d{2}\\s*(?:[-–—]|\\s(?:to|till|until)\\s)\\s*(?:(?:${MONTH}\\s+)?(?:19|20)\\d{2}|Present|Current|Now)(?:\\s*\\(.*\\))?$`, "i");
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
export function parseLinkedInExport(text: string, nameHint?: string, platform: Platform = "linkedin"): Parsed {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !PAGE.test(l));
  const p = emptyProfile(platform);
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

/** Every field the platform declares is read by its own label ("Bio: ..." on GitHub, "Pinned repositories: ..."). */
const fieldLabels = (platform: Platform): typeof LABELS =>
  PLATFORMS[platform].fields.filter((f) => f.key !== "experience" && f.key !== "openToWork").map((f) => [new RegExp(`^${f.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
    f.key === "skills" ? LABELS[2][1] : (p, v) => {
      if (f.key === "headline" || f.key === "about" || f.key === "location") p[f.key] ||= v;
      else p.extras[f.key] ||= v.slice(0, 1000);
    }]);

/** Pasted text (any platform's fields): "Label: value" lines and "Label" headings; LinkedIn's export layout if declared. Pure. */
export function parsePastedProfile(text: string, platform: Platform, nameHint?: string): Parsed {
  const raw = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (PLATFORMS[platform].import.includes("linkedin-pdf") && isLinkedInExport(raw)) return parseLinkedInExport(text, nameHint, platform);
  const p = emptyProfile(platform);
  const labels = [...LABELS, ...fieldLabels(platform)];
  const known = (seg: string) => { const m = seg.match(/^([^:]{2,40}):\s*(.+)$/); return !!m && labels.some(([re]) => re.test(m[1].trim())); };
  // "Label: value | Label: value" on one line: split only when every part is a known label (a headline may contain "|").
  const lines = raw.flatMap((l) => { const parts = l.split(/\s*\|\s*/); return parts.length > 1 && parts.every(known) ? parts : [l]; });
  const leftovers: string[] = [];
  let heading: ((p: PlatformProfile, v: string) => void) | null = null;
  let buf: string[] = [];
  const flush = () => { if (heading && buf.length) heading(p, heading === LABELS[2][1] ? buf.join(", ") : unwrap(buf)); buf = []; };
  for (const l of lines) {
    const label = labels.find(([re]) => re.test(l.replace(/:$/, "")));
    const inline = l.match(/^([^:]{2,40}):\s*(.+)$/);
    const il = inline && labels.find(([re]) => re.test(inline[1].trim()));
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
  `This text is from the user's own ${PLATFORMS[platform].name} profile. Put it into: headline, about, location, ` +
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
  return platformImportJob.request(userId, async (c) => (await c.query<{ id: string }>(
    `INSERT INTO platform_profile_imports (user_id, platform, text, draft, warnings) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [userId, platform, parsed.leftovers.join("\n"), draft, parsed.warnings])).rows[0].id);
}

const MODEL_SKIPPED = "Some text outside the known sections wasn't read: check the draft before saving.";
/** Leftover job: one model call over the leftovers; on failure (or a lost worker) the deterministic draft is still returned. Text is cleared. */
export const platformImportJob = defineJob<{ platform: Platform; text: string | null; draft: PlatformProfile; warnings: string[] }>({
  table: "platform_profile_imports", queue: "platform-import", tag: "platform-import", cap: () => config.IMPORT_DAILY_CAP, failMsg: IMPORT_FAILED,
  claim: "platform, text, draft, warnings",
  reapSet: `status = 'ready', text = NULL, warnings = warnings || '${MODEL_SKIPPED.replaceAll("'", "''")}'::text`,
  work: async (job, id) => {
    let draft = job.draft;
    const warnings = [...job.warnings];
    try {
      const { output } = await llmObject(LeftoverSchema, { task: "platform-import" }, IMPORT_SYSTEM, leftoverPrompt(job.platform, job.text ?? ""));
      const m = mergeLeftovers(draft, output, job.text ?? "");
      draft = m.profile;
      if (m.dropped) warnings.push(`${m.dropped} detail${m.dropped > 1 ? "s" : ""} that weren't in your text were left out.`);
    } catch (e) {
      console.warn(`[platform-import] ${id}: model failed, keeping the parsed sections:`, e);
      warnings.push(MODEL_SKIPPED);
    }
    return { draft: JSON.stringify(draft), warnings, text: null };
  },
});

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
    const [ps, pe] = splitRange(e.dates);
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

/** PlatformProfile columns; every other field key lives in `extras`. */
const CORE = new Set(["headline", "about", "experience", "skills", "location", "openToWork"]);
type Value = string | string[] | PlatformProfile["experience"] | boolean | null;
const valueOf = (p: PlatformProfile, key: string): Value => (CORE.has(key) ? p[key as keyof PlatformProfile] as Value : p.extras[key] ?? "");
const filled = (v: Value) => (typeof v === "string" ? !!v.trim() : Array.isArray(v) ? v.length > 0 : v === true);
const asText = (v: Value) => (typeof v === "string" ? v.trim() : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : `${x.title}\n${x.description}`)).join(", ") : "");
const asList = (v: Value): unknown[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : []);
/** First match of `term` in `text`, or -1. */
const at = (text: string, term: string) => termPattern(term).exec(text)?.index ?? -1;

type Ctx = { p: PlatformProfile; roleTerm: string | null; terms: string[]; evidencedMissing: string[]; cons: PlatformChecks["consistency"] | null; now: Date; spec: (k: string) => FieldSpec | undefined };
/** null = not applicable; true = pass; an object = fail, with the values for the rule's why/fix template. */
type Outcome = null | true | Record<string, string | number>;

/** One generic check over the rule's fields. Pure. */
function runCheck(c: Check, keys: string[], x: Ctx): Outcome {
  const key = keys[0];
  const v = key ? valueOf(x.p, key) : null;
  const text = asText(v);
  switch (c.type) {
    case "present": {
      if (c.keys) {
        const bad = asList(v).filter((r) => c.keys!.some((k) => !String((r as Record<string, unknown>)[k] ?? "").trim()));
        return bad.length ? { count: bad.length } : asList(v).length ? true : null;
      }
      const missing = keys.filter((k) => !filled(valueOf(x.p, k)));
      const failed = c.any ? missing.length === keys.length : missing.length > 0;
      return failed ? { missing: missing.map((k) => x.spec(k)?.label ?? k).join(" and ") } : true;
    }
    case "minLen": {
      const n = c.n ?? x.spec(key)?.minLen;
      return !text || n === undefined ? null : text.length < n ? { n, len: text.length } : true;
    }
    case "maxLen": {
      const n = c.n ?? x.spec(key)?.maxLen;
      if (n === undefined) return null;
      if (c.key) {
        const long = asList(v).filter((r) => String((r as Record<string, unknown>)[c.key!] ?? "").length > n);
        return long.length ? { n, count: long.length } : true;
      }
      return !text ? null : text.length > n ? { n, len: text.length } : true;
    }
    case "count": {
      const len = asList(v).length;
      const max = c.max ?? (c.min === undefined ? x.spec(key)?.maxItems : undefined);
      if (!len) return null;
      if (max !== undefined && len > max) return { n: max, len, over: len - max };
      return c.min !== undefined && len < c.min ? { n: c.min, len } : true;
    }
    case "keywords": {
      const within = (t: string) => { const i = at(text, t); return i >= 0 && i < (c.within ?? Infinity); };
      if (c.terms === "evidenced") return x.evidencedMissing.length ? { terms: x.evidencedMissing.slice(0, 5).join(", ") } : true;
      if (!text) return null;
      if (c.terms === "role") return !x.roleTerm ? null : within(x.roleTerm) ? true : {};
      return !x.terms.length ? null : x.terms.some(within) ? true : {};
    }
    case "metric":
      return !text ? null : METRIC.test(text) ? true : {};
    case "specific": {
      const soft = asList(v).map(String).filter((s) => SOFT.test(s.trim()));
      return soft.length ? { first: soft[0], terms: soft.slice(0, 3).join(", ") } : asList(v).length ? true : null;
    }
    case "matches":
      return new RegExp(c.pattern, "i").test(text) !== !!c.not ? true : {};
    case "fresh": {
      const days = (x.now.getTime() - new Date(x.p.updatedAt).getTime()) / 86_400_000;
      return days > c.days ? { len: Math.floor(days) } : true;
    }
    case "consistent":
      return !x.cons ? null : x.cons.length ? { count: x.cons.length, first: x.cons[0].issue } : true;
  }
}

const fill = (t: string, vars: Record<string, string | number>) => t.replace(/\{(\w+)(?:\|(\w+)(?:\|(\w+))?)?\}/g, (m, k: string, one?: string, many?: string) =>
  !(k in vars) ? m : one ? plural(Number(vars[k]), one, many) : String(vars[k]));

/** Deterministic profile checks for any registry platform: its rules, grouped into items. Pure (pass `now` for tests). */
export function platformChecks(p: PlatformProfile, opts: { resume: Resume | null; jobText?: string | null; roleTitle?: string | null; now?: Date }): PlatformChecks {
  const now = opts.now ?? new Date();
  const def = PLATFORMS[p.platform];
  const terms = targetTerms(opts.resume, opts.jobText ?? null, opts.roleTitle ?? null);
  const roleTerm = terms[0] ?? null;
  const expText = p.experience.map((e) => `${e.title}\n${e.description}`).join("\n");
  const fields: [string, string][] = [["headline", p.headline], ["about", p.about], ["experience", expText], ["skills", p.skills.join(", ")],
    ["extras", Object.values(p.extras).join("\n")]];
  const searchKeywords = terms.map((term) => {
    const where = fields.filter(([, t]) => has(t, term)).map(([f]) => f);
    return { term, inProfile: where.length > 0, where };
  });
  const resumeText = opts.resume ? resumeAllText(opts.resume) : "";
  const evidencedMissing = searchKeywords.filter((k) => k.term !== roleTerm && !k.inProfile && resumeText && has(resumeText, k.term)).map((k) => k.term);
  const cons = opts.resume ? consistency(p, opts.resume, now) : null;
  const ctx: Ctx = { p, roleTerm, terms, evidencedMissing, cons, now, spec: (k) => def.fields.find((f) => f.key === k) };
  const base = { role: roleTerm ?? "", terms: terms.slice(0, 3).join(", ") };

  // Rules sharing an item form one check; the first failing rule decides it.
  const groups = new Map<string, Rule[]>();
  for (const r of def.rules) {
    const id = r.item ?? [r.field ?? r.id].flat()[0];
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  const items: Item[] = [];
  for (const [id, rules] of groups) {
    let first: Rule | null = null;
    let failed: { r: Rule; vars: Record<string, string | number> } | null = null;
    for (const r of rules) {
      const keys = r.field === undefined ? [] : [r.field].flat();
      if (r.when && runCheck(r.when, keys, ctx) !== true) continue;
      const o = runCheck(r.check, keys, ctx);
      if (o === null) continue;
      first ??= r;
      if (o !== true) { failed = { r, vars: { ...base, ...o } }; break; }
    }
    if (!first) continue;
    const shown = failed?.r ?? first;
    const label = failed?.r.label ?? rules[0].label ?? ctx.spec([rules[0].field ?? ""].flat()[0])?.label ?? id;
    items.push({ id, label, status: failed ? failed.r.level : "pass", why: fill(`${shown.id}: ${shown.why}`, failed?.vars ?? base), fix: failed ? fill(failed.r.fix, failed.vars) : "" });
  }

  const score = items.length ? Math.round((100 * items.reduce((n, i) => n + (i.status === "pass" ? 1 : i.status === "warn" ? 0.5 : 0), 0)) / items.length) : 0;
  return { score, items, searchKeywords, consistency: cons ?? [] };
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

const REWRITE_FAILED = "Couldn't write suggestions right now. Try again in a few minutes.";
const RewriteSchema = z.object({
  headlines: z.array(z.string()).optional(),
  about: z.string().optional(),
  experience: z.array(z.object({ index: z.number(), after: z.string() })).optional(),
  skillsAdd: z.array(z.string()).optional(),
  skillsOrder: z.array(z.string()).optional(),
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
const PROFILE_WORDS = "I I'm I've I'd My Let's Open Reach Feel Connect Message DM Happy Currently Previously Hi Hello";

export function rewritePrompt(i: RewriteInput): string {
  const L = limits(i.platform);
  const label = (k: string) => fieldSpec(i.platform, k)?.label.toLowerCase() ?? k;
  const terms = targetTerms(i.resume, i.jobText, i.roleTitle);
  const best = strongestResult(i.resume, i.jobText ?? terms.join(" "));
  const asks = [
    `headlines: 3 different ${label("headline")} options, each ${L.headlineMin > 1 ? `${L.headlineMin}-${L.headline}` : `at most ${L.headline}`} characters, target title first, then 2-5 search terms the resume supports.`,
    L.about ? `about (the ${label("about")}): first person, at most ${L.about} characters. Open with a hook (role + what you do), then proof: real results with their numbers exactly as the resume writes them` +
      (best ? ` (e.g. "${best}")` : "") + `, then the key skills, then a one-line call to action. Use "${PLACEHOLDER}" where a detail would help but the resume lacks it.` : "",
    i.profile.experience.length ? `experience: for roles E0..En, a better description (at most ${L.role} characters) as [{index, after}], only facts from that role.` : "",
    L.skills ? `skillsAdd: specific skills the resume shows that the profile lacks (no soft skills); skillsOrder: the profile's skills ordered by relevance to the target.` : "",
  ].filter(Boolean);
  return (
    `Target role: ${i.roleTitle || terms[0] || "(not set)"}\n` +
    `Recruiter search terms for the target, most important first: ${terms.join(", ") || "(none)"}\n` +
    (i.jobText ? `Target job description:\n"""\n${i.jobText.slice(0, 2500)}\n"""\n` : "") +
    `Resume:\n"""\n${resumeAllText(i.resume).slice(0, 4000)}\n"""\nCurrent ${PLATFORMS[i.platform].name} profile:\nHeadline: ${i.profile.headline}\nAbout: ${i.profile.about.slice(0, 2000)}\n` +
    `Skills: ${i.profile.skills.join(", ")}\n` + i.profile.experience.map((e, k) => `E${k}: ${e.title} at ${e.company} (${e.dates}): ${e.description.slice(0, 600)}`).join("\n") + `\n\n` +
    `Write, using ONLY facts from the resume and profile (search terms the resume doesn't support must NOT be claimed):\n` +
    asks.map((x, k) => `${k + 1}. ${x}\n`).join("")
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
  const L = limits(i.platform);
  const ref = `${resumeAllText(i.resume)}\n${profileText(i.profile)}\n${PROFILE_WORDS} ${PLATFORMS[i.platform].name}`;
  const resumeRef = resumeAllText(i.resume);
  const jobKw = i.jobText ? jobTerms(i.resume, i.jobText).map((t) => t.term) : [];
  let dropped = 0;
  const grounded = (t: string) => isGrounded(t, ref, { placeholder: PLACEHOLDER, jobKeywords: jobKw });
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
  about = L.about ? fit(about, L.about) : "";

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
    if (inProfile.has(canonSkill(x)) || SOFT.test(x)) return false;
    if (!evidenced(x)) { if ((out.skillsAdd ?? []).includes(x)) dropped++; return false; }
    return true;
  }))].slice(0, Math.max(0, L.skills - i.profile.skills.length));
  const known = new Map([...i.profile.skills, ...add].map((x) => [x.toLowerCase(), x]));
  const reorder = [...new Set((out.skillsOrder ?? []).map((x) => known.get(clean(x).toLowerCase())).filter((x): x is string => !!x))];
  for (const x of known.values()) if (!reorder.includes(x)) reorder.push(x);

  const result: PlatformRewrite = { headlines: headlines.slice(0, 3), about, experience, skills: { add, reorder } };
  return { result, dropped };
}

/** Headlines built only from resume fields (title, company, evidenced target skills): always grounded. */
export function fallbackHeadlines(i: RewriteInput): string[] {
  const L = limits(i.platform);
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

/** Rewrite job: one guarded LLM call over a snapshot of profile + resume + job text (cleared once done). */
export const rewriteJob = defineJob<{ input: RewriteInput }>({
  table: "platform_profile_rewrites", queue: "profile-rewrite", tag: "profile-rewrite", cap: () => config.PROFILE_REWRITE_DAILY_CAP, failMsg: REWRITE_FAILED, claim: "input",
  work: async (job, id) => {
    const { output } = await llmObject(RewriteSchema, { task: "profile-rewrite", platform: job.input.platform }, REWRITE_SYSTEM, rewritePrompt(job.input));
    const { result, dropped } = buildRewrite(job.input, output);
    console.log(`[profile-rewrite] ${id}: ${result.headlines.length} headlines, ${result.experience.length} roles, dropped ${dropped} ungrounded`);
    return { result: JSON.stringify(result), input: "{}" };
  },
});

/** Queue a rewrite within PROFILE_REWRITE_DAILY_CAP. An active one for the platform is reused. */
export const requestRewrite = (userId: string, platform: Platform, goalId: string | null, input: RewriteInput) =>
  rewriteJob.request(userId, async (c) => (await c.query<{ id: string }>(
    `INSERT INTO platform_profile_rewrites (user_id, platform, goal_id, input) VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, platform, goalId, JSON.stringify(input)])).rows[0].id, { where: "platform = $2", params: [platform] });
