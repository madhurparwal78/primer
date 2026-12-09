/**
 * Fabrication guards for model output about the user: a rewrite may only use facts (numbers, names, tools) found in a
 * reference text (their resume, profile, the job listing, cited sources). Every feature that writes about the user
 * (tailoring, apply prep, stories, mock answers, briefs, profile rewrites, interview outlines) goes through here.
 */

import { sentences } from "@/lib/text";

/** Where a needed fact is missing, the model writes this instead of inventing one. */
export const PLACEHOLDER = "[add detail]";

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

// Salutations and pronouns aren't facts: allowed even though the reference doesn't contain them.
const LETTER_WORDS = "Dear Hiring Manager Team Sincerely Regards Best Kind Thank Thanks Yours I I'm I've I'd My Hello Hi";

/** `text` introduces nothing beyond `reference` (an optional placeholder is ignored; job keywords must be in the reference too). */
export const isGrounded = (text: string, reference: string, opts: { placeholder?: string; jobKeywords?: string[] } = {}) =>
  !introducedTerms(opts.placeholder ? text.replaceAll(opts.placeholder, "") : text, reference, opts.jobKeywords).length;

/** Keep only sentences that introduce nothing outside the resume + listing (placeholders allowed). */
export function groundText(text: string, reference: string): { text: string; dropped: number } {
  const ref = `${reference}\n${LETTER_WORDS}`;
  let dropped = 0;
  const paras = text.split(/\n+/).map((p) => sentences(p).filter((s) => {
    const ok = isGrounded(s, ref, { placeholder: PLACEHOLDER });
    if (!ok) dropped++;
    return ok;
  }).join(" ").trim()).filter(Boolean);
  return { text: paras.join("\n\n"), dropped };
}
