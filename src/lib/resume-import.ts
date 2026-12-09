import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { ResumeSchema } from "@/lib/resume";
import type { Resume } from "@/lib/types";

export const IMPORT_FAILED = "Couldn't read your resume right now. Try again in a few minutes.";
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 6000; // what the model sees (small local models have ~4k-token contexts)

export type FileKind = "pdf" | "docx" | "text";

/** Kind from the file's own bytes (never trusts the name or content-type alone); null = not a supported file. */
export function sniff(buf: Buffer, filename: string): FileKind | null {
  const ext = filename.toLowerCase().match(/\.([a-z]+)$/)?.[1] ?? "";
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return ext === "pdf" ? "pdf" : null;
  // DOCX = a zip whose (uncompressed) file names include word/document.xml.
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return ext === "docx" && buf.includes("word/document.xml") ? "docx" : null;
  if (ext !== "txt" && ext !== "md") return null;
  if (buf.subarray(0, 8192).includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return "text";
  } catch {
    return null;
  }
}

export async function extractText(buf: Buffer, kind: FileKind): Promise<string> {
  let text: string;
  if (kind === "pdf") {
    const { getDocumentProxy, extractText: pdfText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    text = (await pdfText(pdf, { mergePages: true })).text;
  } else if (kind === "docx") {
    const mammoth = await import("mammoth");
    text = (await mammoth.extractRawText({ buffer: buf })).value;
  } else text = buf.toString("utf8");
  return text.replace(/\r\n?/g, "\n").replace(/[ \t ]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

const s = z.string().nullable().optional();
const DraftSchema = z.object({
  name: s, headline: s, email: s, phone: s, location: s, summary: s,
  links: z.array(z.object({ label: s, url: s })).nullable().optional(),
  experience: z.array(z.object({ company: s, title: s, location: s, start: s, end: s, bullets: z.array(z.string()).nullable().optional() })).nullable().optional(),
  education: z.array(z.object({ school: s, degree: s, start: s, end: s, details: s })).nullable().optional(),
  skills: z.array(z.string()).nullable().optional(),
  projects: z.array(z.object({ name: s, url: s, bullets: z.array(z.string()).nullable().optional() })).nullable().optional(),
  certifications: z.array(z.string()).nullable().optional(),
});
type Draft = z.infer<typeof DraftSchema>;

const SYSTEM =
  "You copy resume text into JSON fields. Respond only with JSON matching the schema. Every value must be copied from the " +
  "given text: never add, guess, reword or improve anything. Dates exactly as written. Leave a field empty when the text lacks it.";

export const importPrompt = (text: string) =>
  `[[IMPORT]]\nPut this resume into the JSON fields: name, headline, email, phone, location, summary, links [{label, url}], ` +
  `experience [{company, title, location, start, end, bullets}], education [{school, degree, start, end, details}], skills, ` +
  `projects [{name, url, bullets}], certifications (one string per certification/licence). Copy text exactly; one bullet per bullet point.\n\nResume text:\n"""\n${text}\n"""`;

/**
 * Model output → Resume, keeping only what the file says: this is copying, so a value with any word absent from the
 * text is dropped, as is a link/email/phone not in it verbatim. Lengths clipped to ResumeSchema limits.
 */
export function groundDraft(d: Draft, text: string): { resume: Resume; dropped: number } {
  let dropped = 0;
  const flat = text.replace(/\s+/g, " ");
  const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const vocab = new Set(words(text));
  const keep = (v: string | null | undefined, max: number, verbatim = false): string => {
    const x = (v ?? "").replace(/\s+/g, " ").trim().replace(/^[-•*▪◦]\s*/, "");
    if (!x) return "";
    if (verbatim ? !flat.toLowerCase().includes(x.toLowerCase()) : words(x).some((w) => !vocab.has(w))) {
      dropped++;
      return "";
    }
    return x.slice(0, max);
  };
  const list = (xs: string[] | null | undefined, n: number, max: number) => (xs ?? []).map((x) => keep(x, max)).filter(Boolean).slice(0, n);
  const url = (u: string | null | undefined) => { const x = keep(u, 500, true); return /^https?:\/\/\S+$/i.test(x) ? x : ""; };
  const resume: Resume = {
    name: keep(d.name, 120), headline: keep(d.headline, 200), email: keep(d.email, 200, true), phone: keep(d.phone, 50, true),
    location: keep(d.location, 120), summary: keep(d.summary, 2000),
    links: (d.links ?? []).map((l) => ({ label: keep(l.label, 60) || "Link", url: url(l.url) })).filter((l) => l.url).slice(0, 10),
    experience: (d.experience ?? []).map((e) => ({
      company: keep(e.company, 120), title: keep(e.title, 120), location: keep(e.location, 120), start: keep(e.start, 30), end: keep(e.end, 30),
      bullets: list(e.bullets, 12, 400),
    })).filter((e) => e.company || e.title || e.bullets.length).slice(0, 20),
    education: (d.education ?? []).map((e) => ({
      school: keep(e.school, 160), degree: keep(e.degree, 160), start: keep(e.start, 30), end: keep(e.end, 30), details: keep(e.details, 600),
    })).filter((e) => e.school || e.degree).slice(0, 10),
    // Models often return grouped lines ("Backend: Node.js, Express, Redis"): one skill per item, label stripped, never cut.
    skills: [...new Set(list(splitSkills(d.skills ?? []), 100, 80))],
    projects: (d.projects ?? []).map((p) => ({ name: keep(p.name, 120), url: url(p.url), bullets: list(p.bullets, 8, 400) }))
      .filter((p) => p.name || p.bullets.length).slice(0, 20),
    certifications: list(d.certifications, 20, 200),
  };
  return { resume, dropped };
}

/** "Languages: Go, SQL; Cloud (AWS, GCP)" → ["Go", "SQL", "Cloud (AWS, GCP)"]: split on , ; | • outside parentheses, drop "Label:" prefixes. */
export function splitSkills(lines: string[]): string[] {
  return lines.flatMap((l) => l.split(/[,;|•·](?![^()]*\))/)).map((x) => x.replace(/^[^:()]{1,30}:\s*/, "").trim()).filter(Boolean);
}

const HEADINGS: [RegExp, "summary" | "experience" | "education" | "skills" | "projects" | "certifications" | "other"][] = [
  [/^(summary|profile|about( me)?|objective)$/i, "summary"],
  [/^(work |professional )?(experience|employment|work history)$/i, "experience"],
  [/^(education|academics?)$/i, "education"],
  [/^((technical |core )?skills|technologies|tech stack)$/i, "skills"],
  [/^(personal |side )?projects$/i, "projects"],
  [/^(licen[cs]es (&|and) )?certifications?( (&|and) licen[cs]es)?$|^certificates?$/i, "certifications"],
  [/^(languages|interests|hobbies|achievements|awards|publications|references|declaration|personal (details|information))$/i, "other"],
];
const BULLET = /^\s*[-•*▪◦●]\s+/;
const DATES = /((?:[A-Z][a-z]{2,8}\.? )?\d{4})\s*[-–—]+\s*((?:[A-Z][a-z]{2,8}\.? )?\d{4}|present|current|now)/i;

/** Deterministic fallback (no LLM): contact lines, then section headings and bullets. Values are verbatim text. */
export function fallbackParse(text: string): Resume {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const r: Resume = { name: "", headline: "", email: "", phone: "", location: "", links: [], summary: "", experience: [], education: [], skills: [], projects: [], certifications: [] };
  r.email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? "";
  r.phone = (text.match(/\+?\d[\d ().-]{7,}\d/g) ?? []).find((p) => p.replace(/\D/g, "").length >= 9 && !DATES.test(p))?.trim() ?? "";
  r.links = textLinks(text).slice(0, 10);
  let section: (typeof HEADINGS)[number][1] | "head" = "head";
  for (let raw of lines) {
    let line = raw.replace(/^#+\s*/, "").replace(/:$/, "").trim();
    const h = HEADINGS.find(([re]) => re.test(line));
    if (h) { section = h[1]; continue; }
    // "Skills: Go, SQL" — a heading with its content on the same line.
    const inline = line.match(/^([^:]{3,30}):\s*(.+)$/);
    const ih = inline && HEADINGS.find(([re]) => re.test(inline[1].trim()));
    if (inline && ih) { section = ih[1]; raw = line = inline[2]; }
    const bullet = BULLET.test(raw) ? raw.replace(BULLET, "").trim() : null;
    if (section === "head") {
      if (!r.name) r.name = line.slice(0, 120);
      else if (!r.headline && !line.includes("@") && !/\d{5,}/.test(line)) r.headline = line.slice(0, 200);
    } else if (section === "summary") r.summary = `${r.summary} ${line}`.trim().slice(0, 2000);
    else if (section === "skills") r.skills.push(...splitSkills([bullet ?? line]));
    else if (section === "experience") {
      if (bullet && r.experience.length) r.experience.at(-1)!.bullets.push(bullet.slice(0, 400));
      else if (!bullet) {
        const d = line.match(DATES);
        const head = line.replace(DATES, "").replace(/[|,–—-]\s*$/, "").trim();
        const [title, company = ""] = head.split(/\s+(?:at|@)\s+|\s*[|,–—]\s*/);
        r.experience.push({ title: title.slice(0, 120), company: company.slice(0, 120), location: "", start: d?.[1] ?? "", end: d?.[2] ?? "", bullets: [] });
      }
    } else if (section === "education") {
      if (bullet && r.education.length) r.education.at(-1)!.details = `${r.education.at(-1)!.details} ${bullet}`.trim().slice(0, 600);
      else {
        const d = line.match(DATES);
        r.education.push({ school: line.replace(DATES, "").replace(/[\s,|–—-]+$/, "").trim().slice(0, 160), degree: "", start: d?.[1] ?? "", end: d?.[2] ?? "", details: "" });
      }
    } else if (section === "certifications") {
      r.certifications!.push((bullet ?? line).slice(0, 200));
    } else if (section === "projects") {
      if (bullet && r.projects.length) r.projects.at(-1)!.bullets.push(bullet.slice(0, 400));
      else if (!bullet) r.projects.push({ name: line.slice(0, 120), url: "", bullets: [] });
    }
  }
  r.skills = [...new Set(r.skills.map((x) => x.slice(0, 60)))].slice(0, 100);
  r.experience = r.experience.slice(0, 20).map((e) => ({ ...e, bullets: e.bullets.slice(0, 12) }));
  r.projects = r.projects.slice(0, 20).map((p) => ({ ...p, bullets: p.bullets.slice(0, 8) }));
  r.education = r.education.slice(0, 10);
  r.certifications = [...new Set(r.certifications)].slice(0, 20);
  return r;
}

// Bare profile links ("linkedin.com/in/asha") count too; stored with https:// (the text's own address).
const LINK = /\bhttps?:\/\/[^\s)>,|]+|\b(?:www\.)?(?:linkedin\.com\/in|github\.com|gitlab\.com|kaggle\.com|medium\.com|behance\.net|huggingface\.co)\/[^\s)>,|]+/gi;
const linkLabel = (url: string) => new URL(url).hostname.replace(/^www\./, "");
/** Every link written in the resume text, as {label, url} (https:// added to bare ones), de-duplicated. Pure. */
export function textLinks(text: string): { label: string; url: string }[] {
  const urls = [...new Set((text.match(LINK) ?? []).map((u) => u.replace(/[.;:]+$/, "")).map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)))];
  return urls.flatMap((url) => { try { return [{ label: linkLabel(url), url }]; } catch { return []; } });
}

const norm = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
/**
 * After structuring: put back links and certifications the text has but the draft lost (verbatim from the text, so
 * nothing is invented), and warn about details a resume has no field for (notice period, …) so the user knows they
 * were not imported. Pure.
 */
export function keepDropped(resume: Resume, text: string): { resume: Resume; warnings: string[] } {
  const warnings: string[] = [];
  const have = new Set([...resume.links.map((l) => norm(l.url)), ...resume.projects.map((p) => norm(p.url)).filter(Boolean)]);
  const missing = textLinks(text).filter((l) => !have.has(norm(l.url)));
  const links = [...resume.links, ...missing].slice(0, 10);
  if (missing.length > links.length - resume.links.length) warnings.push(`Only 10 links fit: ${missing.slice(links.length - resume.links.length).map((l) => l.url).join(", ")} were left out.`);
  const parsedCerts = fallbackParse(text).certifications ?? [];
  const certifications = [...new Set([...(resume.certifications ?? []), ...parsedCerts])].slice(0, 20);
  const notice = text.match(/\bnotice period\b\s*[:\-–]?\s*([^\n]{1,60})/i);
  if (notice) warnings.push(`Notice period ("${notice[1].trim()}") isn't part of a resume, so it wasn't imported: add it when you apply.`);
  for (const [re, what] of [[/^\s*(languages( known)?|spoken languages)\s*[:\n]/im, "Languages"], [/^\s*(date of birth|dob|marital status|nationality)\b/im, "Personal details (date of birth, marital status…)"], [/\b(current|expected) (ctc|salary)\b/i, "Salary details"]] as const) {
    if (re.test(text)) warnings.push(`${what} weren't imported: the resume has no field for them.`);
  }
  return { resume: { ...resume, links, certifications }, warnings };
}

/** Queue a structuring job for already-extracted text (the file itself is never stored), within the daily cap. */
export function requestImport(userId: string, text: string): Promise<{ id: string } | "daily_limit"> {
  return cappedJob({
    userId, table: "resume_imports", cap: config.IMPORT_DAILY_CAP, queue: "resume-import", failMsg: IMPORT_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(`INSERT INTO resume_imports (user_id, text) VALUES ($1, $2) RETURNING id`, [userId, text])).rows[0].id,
  });
}

/** Worker job: ONE LLM call, grounded; the fallback parser when it fails or finds nothing. The text is deleted after. */
export async function runImport(id: string): Promise<void> {
  const [job] = await q<{ text: string | null }>(
    `UPDATE resume_imports SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING text`, [id]);
  if (!job) return;
  const text = job.text ?? "";
  const warnings: string[] = [];
  if (text.length > MAX_TEXT) warnings.push("Your resume is long: only its first part was read. Check the later sections.");
  let resume: Resume | null = null;
  try {
    const { output } = await llmObject(DraftSchema, SYSTEM, importPrompt(text.slice(0, MAX_TEXT)));
    const g = groundDraft(output, text);
    if (g.dropped) warnings.push(`${g.dropped} detail${g.dropped > 1 ? "s" : ""} that weren't in your file were left out.`);
    if (g.resume.name || g.resume.experience.length) resume = g.resume;
  } catch (e) {
    console.warn(`[resume-import] ${id}: model failed, using the simple parser:`, e);
  }
  if (!resume) {
    resume = fallbackParse(text);
    warnings.push("Read with a simple parser: please check every section before saving.");
  }
  const kept = keepDropped(resume, text);
  resume = kept.resume;
  warnings.push(...kept.warnings);
  const parsed = ResumeSchema.safeParse(resume);
  if (!parsed.success) console.warn(`[resume-import] ${id}: draft failed validation`, parsed.error.issues[0]);
  if (!resume.experience.length) warnings.push("No work experience was found. Add it before saving.");
  await q(
    `UPDATE resume_imports SET status = $2, draft = $3, warnings = $4, text = NULL, error = $5, error_detail = $6, updated_at = now() WHERE id = $1`,
    parsed.success
      ? [id, "ready", JSON.stringify(parsed.data), warnings, null, null]
      : [id, "failed", null, [], IMPORT_FAILED, JSON.stringify(parsed.error.issues[0]).slice(0, 2000)],
  );
}
