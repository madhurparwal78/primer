import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { defineJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { resumeAllText } from "@/lib/resume";
import { recruiterSearchMatch } from "@/lib/resume-checks";
import { applyTailor, tailorResume } from "@/lib/tailor";
import type { ApplyPrepResult, Resume } from "@/lib/types";
import { groundText, introducedTerms, PLACEHOLDER } from "@/lib/grounding";

/**
 * Apply prep: a cover letter, screening answers and a tailored resume copy for one tracked application. The user
 * reviews them and applies on the employer's site; nothing is ever submitted for them.
 */
const PREP_FAILED = "Couldn't prepare this application right now. Try again in a few minutes.";

const PrepSchema = z.object({
  coverLetter: z.string(),
  answers: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
});
const SYSTEM =
  "You help a job seeker prepare an application they will submit themselves. Respond only with JSON matching the schema. " +
  "Use ONLY facts from their resume and the job listing: never invent employers, titles, dates, numbers, tools or achievements.";

/** Common screening questions used when the model returns fewer than 4. */
const COMMON = [
  "Why are you interested in this role?",
  "What relevant experience do you have for this position?",
  "Describe a project you are proud of.",
  "What is your notice period or earliest start date?",
  "What are your salary expectations?",
];

const METRIC = /\d[\d,.]*\s*(%|x\b|k\b|m\b|\+)?|[$€£₹]\s?\d|\b(doubled|tripled|halved)\b/gi;
/** Numbers that measure something ("40%", "₹2 crore", "3x", "1,200"); bare years ("2021") don't count. */
const metricsOf = (t: string) => (t.match(METRIC) ?? []).map((m) => m.trim()).filter((m) => !/^(19|20)\d\d$/.test(m));
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? []).filter((w) => w.length > 3 || /[+#]/.test(w)));
/**
 * The candidate's strongest quantified result for this job: a resume bullet with a number, ranked by how many of the
 * JD's words it shares (then by how many numbers it has). null when no bullet has a number. Pure.
 */
export function strongestResult(resume: Resume, jobText: string): string | null {
  const jd = words(jobText);
  const bullets = [...resume.experience.flatMap((e) => e.bullets), ...resume.projects.flatMap((p) => p.bullets)]
    .map((b) => b.trim()).filter((b) => metricsOf(b).length > 0);
  const score = (b: string) => [...words(b)].filter((w) => jd.has(w)).length * 10 + Math.min(3, metricsOf(b).length);
  return bullets.map((b, i) => ({ b, i, s: score(b) })).sort((x, y) => y.s - x.s || x.i - y.i)[0]?.b ?? null;
}

export function prepPrompt(resume: Resume, jobText: string): string {
  const best = strongestResult(resume, jobText);
  return (
    `Job listing:\n"""\n${jobText.slice(0, 4000)}\n"""\nResume:\n"""\n${resumeAllText(resume).slice(0, 5000)}\n"""\n` +
    `1. coverLetter: 3 short paragraphs (under 250 words) for this job, built only on facts in the resume, naming the ` +
    `company and role from the listing. Where a specific detail would help but the resume lacks it, write the literal ` +
    `placeholder "${PLACEHOLDER}" instead of inventing it.` +
    (best ? ` It MUST include this result from the resume, with its numbers exactly as written: "${best}".` : "") + `\n` +
    `2. answers: 4-6 screening questions this employer is likely to ask (work authorization, experience with the main ` +
    `required skill, why this company, notice period, salary expectations) with a short first-person answer each, from ` +
    `the resume only; use "${PLACEHOLDER}" for anything the resume doesn't say.`
  );
}


/** The letter must carry the strongest result: if the model left out its numbers, add the bullet (verbatim) after the opening. */
function withResult(letter: string, best: string | null): string {
  if (!best) return letter;
  const nums = metricsOf(best).map((n) => n.toLowerCase());
  if (nums.every((n) => letter.toLowerCase().includes(n))) return letter;
  const sentence = `One result I'm proud of: ${best.charAt(0).toLowerCase()}${best.slice(1).replace(/[.;\s]+$/, "")}.`;
  const paras = letter.split(/\n\n+/);
  // After the greeting + first paragraph; a one-block letter gets it before its sign-off line.
  const at = paras.length >= 3 ? 2 : paras.length === 2 ? 1 : 0;
  if (paras.length === 1) {
    const lines = letter.split("\n");
    const sign = lines.findIndex((l) => /^(sincerely|regards|best|kind regards|thank you|thanks)\b/i.test(l.trim()));
    if (sign > 0) return [...lines.slice(0, sign), sentence, ...lines.slice(sign)].join("\n");
    return `${letter}\n\n${sentence}`;
  }
  return [...paras.slice(0, at), sentence, ...paras.slice(at)].join("\n\n");
}

/** Pure: guard the model output into the final letter + 4-6 answers. Exported for tests. */
export function buildPrep(resume: Resume, jobText: string, out: z.infer<typeof PrepSchema>, names: { company: string; role: string }): { coverLetter: string; answers: ApplyPrepResult["answers"]; dropped: number } {
  const ref = `${resumeAllText(resume)}\n${jobText}\n${names.company}\n${names.role}`;
  const letter = groundText(out.coverLetter, ref);
  let dropped = letter.dropped;
  const base = letter.text.length >= 80 ? letter.text
    : `Dear Hiring Manager,\n\nI'm applying for the ${names.role} role at ${names.company}. ${PLACEHOLDER}\n\nSincerely,\n${resume.name || PLACEHOLDER}`;
  const coverLetter = withResult(base, strongestResult(resume, jobText));
  const answers: ApplyPrepResult["answers"] = [];
  for (const a of out.answers ?? []) {
    const question = a.question.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!question || answers.some((x) => x.question.toLowerCase() === question.toLowerCase())) continue;
    const g = groundText(a.answer, ref);
    dropped += g.dropped;
    answers.push({ question, answer: g.text.slice(0, 1500) || PLACEHOLDER });
  }
  for (const question of COMMON) {
    if (answers.length >= 4) break;
    if (!answers.some((x) => x.question.toLowerCase() === question.toLowerCase())) answers.push({ question, answer: PLACEHOLDER });
  }
  return { coverLetter, answers: answers.slice(0, 6), dropped };
}

/** Apply prep job: one LLM call (letter + answers) + one tailoring call → a tailored resume copy linked to the application. */
export const prepJob = defineJob<{ user_id: string; application_id: string; job_text: string; resume: Resume; apply_url: string }>({
  table: "apply_preps", queue: "apply-prep", tag: "prep", cap: () => config.APPLY_PREP_DAILY_CAP, failMsg: PREP_FAILED,
  claim: "user_id, application_id, job_text, resume, apply_url",
  work: async (job, id) => {
    const [app] = await q<{ company: string; role: string }>(`SELECT company, role FROM applications WHERE id = $1 AND user_id = $2`, [job.application_id, job.user_id]);
    if (!app) throw new Error("application deleted");
    // Same number as /resume's "Recruiter search match" for this resume + job text.
    const match = recruiterSearchMatch(job.resume, job.job_text);
    const { output } = await llmObject(PrepSchema, { task: "apply-prep" }, SYSTEM, prepPrompt(job.resume, job.job_text));
    const { coverLetter, answers, dropped } = buildPrep(job.resume, job.job_text, output, app);
    let resumeVersionId: string | null = null;
    try {
      const { result } = await tailorResume(job.resume, job.job_text);
      const tailored = applyTailor(job.resume, result, result.bullets.map((_, i) => i), true, true);
      [{ id: resumeVersionId }] = await q<{ id: string }>(
        `INSERT INTO resume_versions (user_id, name, data) VALUES ($1, $2, $3) RETURNING id`,
        [job.user_id, `${app.role} at ${app.company}`.slice(0, 200), JSON.stringify(tailored)]);
      await q(`UPDATE applications SET resume_version_id = $3, updated_at = now() WHERE id = $1 AND user_id = $2`, [job.application_id, job.user_id, resumeVersionId]);
    } catch (e) {
      console.warn(`[prep] ${id}: tailoring failed, continuing without a tailored resume:`, e); // letter + answers still useful
    }
    const reasons = [match.matched.length ? `Your resume shows ${match.matched.slice(0, 6).join(", ")}.` : "Your resume shows few of this job's skills.",
      ...(match.missing.length ? [`Not shown on your resume: ${match.missing.slice(0, 5).join(", ")}.`] : [])];
    const result: ApplyPrepResult = { fitScore: match.score, searchMatch: match, reasons, resumeVersionId, coverLetter, answers, applyUrl: job.apply_url };
    console.log(`[prep] ${id}: ${answers.length} answers, dropped ${dropped} ungrounded sentences, resume version ${resumeVersionId ?? "none"}`);
    return { result: JSON.stringify(result) };
  },
});

/** Queue prep for an application (snapshots job text + resume), within APPLY_PREP_DAILY_CAP. An active one is reused. */
export const requestPrep = (userId: string, input: { applicationId: string; jobText: string; resume: Resume; applyUrl: string }) =>
  prepJob.request(userId, async (c) => (await c.query<{ id: string }>(
    `INSERT INTO apply_preps (user_id, application_id, job_text, resume, apply_url) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [userId, input.applicationId, input.jobText, JSON.stringify(input.resume), input.applyUrl],
  )).rows[0].id, { where: "application_id = $2", params: [input.applicationId] });
