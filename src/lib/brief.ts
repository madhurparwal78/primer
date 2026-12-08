import { z } from "zod";
import { cached } from "@/lib/cache";
import { config } from "@/lib/config";
import { fetchHn } from "@/lib/connectors/hn";
import { fetchSearxng } from "@/lib/connectors/searxng";
import { fetchWikipedia } from "@/lib/connectors/wikipedia";
import { q } from "@/lib/db";
import { cappedJob } from "@/lib/jobs";
import { llmObject } from "@/lib/llm";
import { getProfile } from "@/lib/profile";
import { introducedTerms, resumeAllText } from "@/lib/resume";
import { groundText, PLACEHOLDER } from "@/lib/jobsearch/prep";
import type { CompanyBrief, RawItem, Resume } from "@/lib/types";

/**
 * Company brief + pitch for one application: public company info (Wikipedia, SearXNG, HN via the query cache), then ONE
 * LLM call. Company claims must cite a source and add nothing beyond it; the pitch never goes beyond the resume.
 */
export const BRIEF_DAILY_CAP = Number(process.env.BRIEF_DAILY_CAP ?? 10);
export const BRIEF_FAILED = "Couldn't prepare the company brief right now. Try again in a few minutes.";

export type Source = { n: number; title: string; url: string; text: string };

const mentions = (company: string) => (it: RawItem) => `${it.title} ${it.text}`.toLowerCase().includes(company.toLowerCase());
async function safe<T>(label: string, fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch (e) {
    console.warn(`[brief] ${label} failed:`, e);
    return [];
  }
}

/** Public sources about the company (numbered from 1) and HN news. Every fetch is cached and may fail independently. */
export async function gatherCompany(company: string): Promise<{ sources: Source[]; news: CompanyBrief["company"]["recentNews"] }> {
  const about = mentions(company);
  const [wiki, web, interview, hn] = await Promise.all([
    safe("wikipedia", () => cached("wikipedia", `company:${company}`, () => fetchWikipedia(`${company} company`, 3))),
    config.SEARXNG_URL ? safe("searxng", () => cached("searxng", `${company} company`, () => fetchSearxng(`${company} company products values`, 5))) : [],
    config.SEARXNG_URL ? safe("searxng", () => cached("searxng", `${company} interview`, () => fetchSearxng(`${company} interview process`, 5))) : [],
    safe("hn", () => cached("hn", `company:${company}`, () => fetchHn(company, 10))),
  ]);
  const seen = new Set<string>();
  const items = [...wiki.filter(about).slice(0, 2), ...web.filter(about), ...interview.filter(about), ...hn.filter(about).slice(0, 3)]
    .filter((it) => it.text.trim() && !seen.has(it.url) && !!seen.add(it.url)).slice(0, 10);
  const sources = items.map((it, i) => ({ n: i + 1, title: it.title.slice(0, 200), url: it.url, text: it.text.replace(/\s+/g, " ").slice(0, 1200) }));
  const news = hn.filter(about).slice(0, 5).map((h) => ({ title: h.title.slice(0, 200), url: h.url, date: h.publishedAt ? String(h.publishedAt).slice(0, 10) : null }));
  return { sources, news };
}

const BriefSchema = z.object({
  summary: z.string().optional(),
  products: z.array(z.string()).optional(),
  values: z.array(z.string()).optional(),
  interviewNotes: z.array(z.string()).optional(),
  tellMeAboutYourself: z.string().optional(),
  whyUs: z.string().optional(),
  questionsToAsk: z.array(z.string()).optional(),
});
const SYSTEM =
  "You prepare a job seeker for an interview. Respond only with JSON matching the schema. Company facts come ONLY from the " +
  "numbered sources, each followed by its citation like [2]. Facts about the candidate come ONLY from their resume and profile.";

export function briefPrompt(ctx: { company: string; role: string; jobText: string; resume: Resume; profile: string; sources: Source[] }): string {
  return (
    `[[BRIEF]]\nCompany: ${ctx.company}\nRole: ${ctx.role}\n` +
    `Sources:\n${ctx.sources.map((s) => `[${s.n}] ${s.title}\n${s.text}`).join("\n") || "(none)"}\n` +
    (ctx.jobText ? `Job description:\n"""\n${ctx.jobText.slice(0, 3000)}\n"""\n` : "") +
    `Resume:\n"""\n${resumeAllText(ctx.resume).slice(0, 5000)}\n"""\n` + (ctx.profile ? `Profile: ${ctx.profile}\n` : "") +
    `Write: summary (2-4 sentences about the company), products (up to 5), values (up to 5), interviewNotes (up to 5, how ` +
    `they interview, only if the sources say): every sentence and item ends with the [n] of the source that states it; ` +
    `leave it out if no source states it. tellMeAboutYourself: a 60-90 second spoken answer (130-220 words, first person) ` +
    `built only from the resume and profile, ending with why this role. whyUs: 3-5 sentences linking facts from the sources ` +
    `to the candidate's resume. questionsToAsk: 4-6 thoughtful questions for the interviewer about this role and company. ` +
    `Never invent the candidate's experience: write "${PLACEHOLDER}" where a detail is missing.`
  );
}

const CITE = /\s*\[(\d+)\]/g;

/** A cited company claim: kept only if it cites a real source and adds nothing beyond the cited sources + company name. */
function cited(claim: string, byN: Map<number, Source>, company: string, used: Set<number>): string | null {
  const ns = [...claim.matchAll(CITE)].map((m) => Number(m[1])).filter((n) => byN.has(n));
  if (!ns.length) return null;
  const text = claim.replace(CITE, "").replace(/\s+/g, " ").trim();
  if (!text || introducedTerms(text, `${ns.map((n) => `${byN.get(n)!.title}\n${byN.get(n)!.text}`).join("\n")}\n${company}`).length) return null;
  ns.forEach((n) => used.add(n));
  return text;
}
const sentences = (t: string) => t.split(/\n+/).flatMap((p) => p.split(/(?<=[.!?](?:\s*\[\d+\])*)\s+(?!\[\d+\])/)).map((s) => s.trim()).filter(Boolean);

const GENERIC_QUESTIONS = [
  "What does success look like in this role after six months?",
  "What is the biggest challenge the team is facing right now?",
  "How is the team structured, and who would I work with most closely?",
  "How do you give feedback and support growth on the team?",
];

/** Pure: guard the model output into the final brief. Exported for tests. */
export function buildBrief(out: z.infer<typeof BriefSchema>, ctx: {
  company: string; role: string; jobText: string; resume: Resume; profile: string; sources: Source[]; news: CompanyBrief["company"]["recentNews"];
}): { brief: CompanyBrief; dropped: number } {
  const byN = new Map(ctx.sources.map((s) => [s.n, s]));
  const used = new Set<number>();
  let dropped = 0;
  const keep = (xs: string[], max: number) => xs.map((x) => {
    const c = cited(x, byN, ctx.company, used);
    if (!c) dropped++;
    return c;
  }).filter((x): x is string => !!x).map((x) => x.slice(0, 300)).slice(0, max);
  const summary = keep(sentences(out.summary ?? ""), 6).join(" ");
  const products = keep(out.products ?? [], 5);
  const values = keep(out.values ?? [], 5);
  const interviewNotes = keep(out.interviewNotes ?? [], 5);
  const me = `${resumeAllText(ctx.resume)}\n${ctx.profile}\n${ctx.company}\n${ctx.role}`;
  const tell = groundText(out.tellMeAboutYourself ?? "", me);
  const why = groundText((out.whyUs ?? "").replace(CITE, ""), `${me}\n${ctx.jobText}\n${ctx.sources.map((s) => `${s.title}\n${s.text}`).join("\n")}`);
  const questionRef = `${ctx.company}\n${ctx.role}\n${ctx.jobText}\n${ctx.sources.map((s) => s.text).join("\n")}`;
  const qs: string[] = [];
  for (const x of new Set((out.questionsToAsk ?? []).map((x) => x.replace(CITE, "").replace(/\s+/g, " ").trim().slice(0, 300)))) {
    if (x.length <= 10 || !x.endsWith("?") || qs.length >= 6) continue;
    if (introducedTerms(x, questionRef).length) dropped++;
    else qs.push(x);
  }
  for (const g of GENERIC_QUESTIONS) if (qs.length < 4 && !qs.includes(g)) qs.push(g);
  dropped += tell.dropped + why.dropped;
  return {
    brief: {
      company: { summary, products, values, recentNews: ctx.news, interviewNotes, sources: ctx.sources.filter((s) => used.has(s.n)).map(({ title, url }) => ({ title, url })) },
      tellMeAboutYourself: tell.text.slice(0, 2000) || `I'm ${ctx.resume.headline || PLACEHOLDER}. ${PLACEHOLDER}`,
      whyUs: why.text.slice(0, 1500) || `${PLACEHOLDER}: link one fact about ${ctx.company} to one thing from your own work.`,
      questionsToAsk: qs,
    },
    dropped,
  };
}

export async function requestBrief(userId: string, applicationId: string, resume: Resume): Promise<{ id: string } | "daily_limit"> {
  const [active] = await q<{ id: string }>(
    `SELECT id FROM company_briefs WHERE application_id = $1 AND user_id = $2 AND status IN ('queued', 'running') AND updated_at > now() - interval '40 minutes'`, [applicationId, userId]);
  if (active) return { id: active.id };
  return cappedJob({
    // ponytail: cast because cappedJob's table union lives in jobs.ts (not B2's file); widen it there when convenient.
    userId, table: "company_briefs" as "tailor_jobs", cap: BRIEF_DAILY_CAP, queue: "company-brief", failMsg: BRIEF_FAILED,
    insert: async (c) => (await c.query<{ id: string }>(
      `INSERT INTO company_briefs (user_id, application_id, resume) VALUES ($1, $2, $3) RETURNING id`, [userId, applicationId, JSON.stringify(resume)])).rows[0].id,
  });
}

/** The career profile as one line for the pitch ("" without a profile). */
async function profileText(userId: string): Promise<string> {
  const p = await getProfile(userId);
  if (!p) return "";
  return [`Target role: ${p.roleTitle || p.roleFamily}`, `level: ${p.level}`, p.yearsExperience !== null ? `${p.yearsExperience} years of experience` : "",
    p.targetCompanies.length ? `target companies: ${p.targetCompanies.join(", ")}` : ""].filter(Boolean).join("; ");
}

export async function runBrief(id: string): Promise<void> {
  const [job] = await q<{ user_id: string; application_id: string; resume: Resume }>(
    `UPDATE company_briefs SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING user_id, application_id, resume`, [id]);
  if (!job) return;
  try {
    const [app] = await q<{ company: string; role: string; job_text: string | null; notes: string }>(
      `SELECT company, role, job_text, notes FROM applications WHERE id = $1 AND user_id = $2`, [job.application_id, job.user_id]);
    if (!app) throw new Error("application deleted");
    const jobText = app.job_text?.trim() || app.notes.trim();
    const [{ sources, news }, profile] = await Promise.all([gatherCompany(app.company), profileText(job.user_id)]);
    const ctx = { company: app.company, role: app.role, jobText, resume: job.resume, profile, sources, news };
    const { output } = await llmObject(BriefSchema, SYSTEM, briefPrompt(ctx));
    const { brief, dropped } = buildBrief(output, ctx);
    console.log(`[brief] ${id}: ${sources.length} sources, dropped ${dropped} ungrounded claims`);
    await q(`UPDATE company_briefs SET status = 'ready', result = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(brief)]);
  } catch (e) {
    console.error(`[brief] ${id} failed:`, e);
    await q(`UPDATE company_briefs SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [id, BRIEF_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}

export async function getBrief(userId: string, applicationId: string): Promise<{ status: string; error?: string; result?: CompanyBrief }> {
  const [row] = await q<{ status: string; error: string | null; result: CompanyBrief | null }>(
    `SELECT status, error, result FROM company_briefs WHERE application_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`, [applicationId, userId]);
  if (!row) return { status: "none" };
  return { status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.result ? { result: row.result } : {}) };
}
