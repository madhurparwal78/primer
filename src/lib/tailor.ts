import { z } from "zod";
import { config } from "@/lib/config";
import { pool, q } from "@/lib/db";
import { getBoss } from "@/lib/research/enqueue";
import { llmObject } from "@/lib/llm";
import { introducedTerms, keywords, resumeAllText, scoreResume, skillTerms } from "@/lib/resume";
import type { Resume, TailorResult } from "@/lib/types";

export const TAILOR_FAILED = "Couldn't tailor your resume right now. Try again in a few minutes.";

const TailorSchema = z.object({
  summary: z.string().nullable().optional(),
  bullets: z.array(z.object({ id: z.number(), after: z.string(), reason: z.string().optional() })).optional(),
});

const SYSTEM =
  "You are a careful resume editor. Respond only with JSON matching the schema. You only reword what the resume already " +
  "says: never add employers, titles, dates, metrics, numbers, tools or achievements that are not in the resume.";

type BulletRef = { section: "experience" | "projects"; entry: number; index: number; text: string };
const bulletRefs = (r: Resume): BulletRef[] => [
  ...r.experience.flatMap((e, entry) => e.bullets.map((text, index) => ({ section: "experience" as const, entry, index, text }))),
  ...r.projects.flatMap((p, entry) => p.bullets.map((text, index) => ({ section: "projects" as const, entry, index, text }))),
];

/** Job lines that aren't "nice to have": the keywords a missing one counts as a gap. */
const requiredText = (job: string) => job.split("\n").filter((l) => !/nice to have|bonus|\bplus\b|preferred|ideally/i.test(l)).join("\n");

export function tailorPrompt(resume: Resume, jobText: string, evidenced: string[], refs: BulletRef[]): string {
  return (
    `[[TAILOR]]\nJob description:\n"""\n${jobText.slice(0, 3000)}\n"""\n` +
    `Job keywords the resume already supports: ${evidenced.join(", ") || "(none)"}\n` +
    `Rewrite the summary and the bullets below so the job's keywords show where the resume ALREADY supports them. Rules: ` +
    `never add an employer, title, date, metric, number, tool or skill that is not already in the resume; quantify only ` +
    `with numbers the bullet already has; keep each rewrite about as long as the original; start bullets with a strong ` +
    `verb. Return summary (or null) and ONLY the bullets you changed, as [{id, after, reason}].\n\n` +
    `Summary: ${resume.summary || "(empty)"}\nSkills: ${resume.skills.join(", ")}\nBullets:\n` +
    refs.map((b, i) => `B${i}: ${b.text}`).join("\n") +
    `\n\nFull resume (reference):\n${resumeAllText(resume).slice(0, 4000)}`
  );
}

/** Pure part of tailoring: guard the model's rewrites and score the result. Exported for tests. */
export function buildTailorResult(resume: Resume, jobText: string, out: z.infer<typeof TailorSchema>): { result: TailorResult; dropped: number } {
  const ref = resumeAllText(resume);
  const jobKw = keywords(jobText);
  const before = scoreResume(resume, jobText);
  const refs = bulletRefs(resume);
  let dropped = 0;
  const lower = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  const added = (b: string, a: string) => before.matched.filter((k) => lower(a).includes(` ${k} `) && !lower(b).includes(` ${k} `));
  // Safe = non-empty, actually different, roughly the same length, and introducing nothing the resume doesn't say.
  const safe = (b: string, a: string) => {
    const ok = a.length > 0 && a !== b.trim() && a.length <= Math.max(b.length * 1.6, b.length + 60) && !introducedTerms(a, ref, jobKw).length;
    if (!ok && a && a !== b.trim()) dropped++;
    return ok;
  };
  const seen = new Set<number>();
  const bullets: TailorResult["bullets"] = [];
  for (const o of out.bullets ?? []) {
    const r = refs[o.id];
    const after = o.after.trim().replace(/^[-•*]\s*/, "");
    if (!r || seen.has(o.id) || !safe(r.text, after)) continue;
    seen.add(o.id);
    bullets.push({ section: r.section, entry: r.entry, index: r.index, before: r.text, after, reason: (o.reason ?? "").trim().slice(0, 200), keywordsAdded: added(r.text, after) });
  }
  const sAfter = out.summary?.trim() ?? "";
  const summary = sAfter && safe(resume.summary, sAfter) ? { before: resume.summary, after: sAfter } : null;
  const skillWords = lower(resume.skills.join(" , "));
  const skillsToAdd = skillTerms(jobText, before.matched).filter((k) => !skillWords.includes(` ${k} `));
  const required = new Set(skillTerms(jobText, keywords(requiredText(jobText))));
  const result: TailorResult = {
    scoreBefore: before.score,
    scoreAfter: scoreResume(applyTailor(resume, { summary, bullets, skillsToAdd }, bullets.map((_, i) => i), true, true), jobText).score,
    missingKeywords: before.missing,
    summary,
    bullets,
    skillsToAdd,
    gaps: before.missing.filter((k) => required.has(k)),
  };
  return { result, dropped };
}

/** A tailored COPY of the resume with the accepted suggestions applied (the input is never mutated). */
export function applyTailor(resume: Resume, r: Pick<TailorResult, "summary" | "bullets" | "skillsToAdd">, accept: number[], summary: boolean, skills: boolean): Resume {
  const out: Resume = structuredClone(resume);
  for (const i of new Set(accept)) {
    const b = r.bullets[i];
    const list = b && (b.section === "experience" ? out.experience[b.entry]?.bullets : out.projects[b.entry]?.bullets);
    if (list && b.index < list.length) list[b.index] = b.after;
  }
  if (summary && r.summary) out.summary = r.summary.after;
  if (skills) out.skills = [...out.skills, ...r.skillsToAdd.filter((s) => !out.skills.some((x) => x.toLowerCase() === s))].slice(0, 100);
  return out;
}

/** Worker job: one LLM call, guarded. A duplicate delivery (row no longer queued) is a no-op. */
export async function runTailor(id: string): Promise<void> {
  const [job] = await q<{ job_text: string; resume: Resume }>(
    `UPDATE tailor_jobs SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING job_text, resume`,
    [id],
  );
  if (!job) return;
  try {
    const before = scoreResume(job.resume, job.job_text);
    const evidenced = skillTerms(job.job_text, before.matched);
    const { output } = await llmObject(TailorSchema, SYSTEM, tailorPrompt(job.resume, job.job_text, evidenced, bulletRefs(job.resume)));
    const { result, dropped } = buildTailorResult(job.resume, job.job_text, output);
    console.log(`[tailor] ${id}: kept ${result.bullets.length} bullet rewrites${result.summary ? " + summary" : ""}, dropped ${dropped} unsafe`);
    await q(`UPDATE tailor_jobs SET status = 'ready', result = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(result)]);
  } catch (e) {
    console.error(`[tailor] ${id} failed:`, e);
    await q(`UPDATE tailor_jobs SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`, [
      id, TAILOR_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000),
    ]);
  }
}

/** Queue a tailoring job (snapshots job text + resume). The per-user daily cap is checked under a per-user lock. */
export async function requestTailor(userId: string, input: { goalId: string | null; jobText: string; resume: Resume }): Promise<{ id: string } | "daily_limit"> {
  const client = await pool.connect();
  let id: string;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tailor:${userId}`]);
    const { rows: [{ n }] } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM tailor_jobs WHERE user_id = $1 AND created_at > now() - interval '24 hours'`, [userId]);
    if (n >= config.TAILOR_DAILY_CAP) {
      await client.query("ROLLBACK");
      return "daily_limit";
    }
    id = (await client.query<{ id: string }>(
      `INSERT INTO tailor_jobs (user_id, goal_id, job_text, resume) VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, input.goalId, input.jobText, JSON.stringify(input.resume)],
    )).rows[0].id;
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  try {
    await (await getBoss()).send("tailor", { id }, { retryLimit: 0, expireInSeconds: 1800 }); // a retry would re-spend the LLM call
  } catch (e) {
    await q(`UPDATE tailor_jobs SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`, [
      id, TAILOR_FAILED, `enqueue failed: ${e instanceof Error ? e.message : String(e)}`,
    ]);
    throw e;
  }
  return { id };
}
