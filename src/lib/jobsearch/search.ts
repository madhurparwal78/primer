import { q, toVec } from "@/lib/db";
import { config } from "@/lib/config";
import { embed } from "@/lib/embed";
import { cappedJob } from "@/lib/jobs";
import { getResume, resumeText } from "@/lib/resume";
import { canonSkill, listingSkills, resumeHas } from "@/lib/skills";
import type { Resume } from "@/lib/types";
import { SOURCES, usable, type ListingIn, type SearchInput } from "./sources";

export const SEARCH_FAILED = "Couldn't reach any job source right now. Try again in a few minutes.";
const MAX_PER_RUN = 300;

// ---- filtering (sources without a query param return whole feeds) ----
const normWords = (s: string) => ` ${s.toLowerCase().replace(/\b(front|back|full)[\s-]+(end|stack)\b/g, "$1$2").replace(/[^\p{L}\p{N}+#]+/gu, " ").trim()} `;
const SYNONYMS: string[][] = [["developer", "engineer", "dev", "programmer"], ["frontend", "ui"], ["devops", "sre"], ["ml", "machine learning"]];
const QUERY_STOP = new Set("a an and or the of in for at to with job jobs role remote".split(" "));
const variants = (w: string) => SYNONYMS.find((g) => g.includes(w)) ?? [w];
const REMOTEISH = /\b(remote|anywhere|worldwide|distributed)\b/i;

/** Every query word (or a synonym) appears in title+description and at least one in the title; then remote/location. */
export function matchesSearch(l: ListingIn, s: Pick<SearchInput, "query" | "location" | "remote">): boolean {
  const words = normWords(s.query).trim().split(" ").filter((w) => w && !QUERY_STOP.has(w));
  const title = normWords(l.title);
  const all = normWords(`${l.title} ${l.description}`);
  const has = (hay: string, w: string) => variants(w).some((v) => hay.includes(` ${v} `));
  if (words.length && (!words.every((w) => has(all, w)) || !words.some((w) => has(title, w)))) return false;
  const remote = l.remote === true || REMOTEISH.test(l.location ?? "");
  if (s.remote) return remote;
  if (!s.location?.trim()) return true;
  const place = s.location.split(",")[0].trim().toLowerCase();
  return remote || (l.location ?? "").toLowerCase().includes(place);
}

// ---- dedupe across sources ----
const norm = (s: string) => s.toLowerCase().replace(/\b(inc|llc|ltd|gmbh|corp|co|limited|plc|ag|se)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
export const dedupeKey = (l: Pick<ListingIn, "company" | "title" | "location">) =>
  [norm(l.company), norm(l.title), REMOTEISH.test(l.location ?? "") ? "remote" : norm(l.location ?? "")].join("|");
/** First occurrence wins (SOURCES lists company boards first). */
export function dedupe<T extends Pick<ListingIn, "company" | "title" | "location">>(ls: T[]): T[] {
  const seen = new Set<string>();
  return ls.filter((l) => !seen.has(dedupeKey(l)) && !!seen.add(dedupeKey(l)));
}

// ---- deterministic fit score (no LLM) ----
/** Cosine of MiniLM vectors mostly sits in 0.1-0.7 (real strong resume/listing pairs ~0.5-0.6): map 0.2 → 0 and 0.8 → 1. */
const simScale = (sim: number) => Math.min(1, Math.max(0, (sim - 0.2) / 0.6));

/**
 * Skill terms the job text asks for (listingSkills: lexicon, the resume's skills, named tools the resume mentions; weighted
 * required > nice-to-have, title x1.5) and which the resume shows. coverage = weighted share, curved (^0.7) so covering
 * most of a job's skills reads as a strong match; null when the job names no skills. Also the resume checks' searchMatch.
 */
export function skillMatch(resume: Resume, jobText: string, company = "") {
  const text = resumeText(resume);
  const lower = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ")} `;
  const wanted = listingSkills(jobText, company, resume.skills, lower);
  const skills = new Set(resume.skills.map(canonSkill));
  const matched = wanted.filter((t) => resumeHas(resume, t.term, skills, text));
  const total = wanted.reduce((n, t) => n + t.weight, 0);
  return {
    wanted, matched,
    coverage: total ? Math.pow(matched.reduce((n, t) => n + t.weight, 0) / total, 0.7) : null,
    missing: wanted.filter((t) => t.lexicon && t.weight >= 1 && !matched.includes(t)).map((t) => t.term).slice(0, 8),
  };
}

/**
 * Recruiter search match: 60% skill coverage (skillMatch) + 40% embedding similarity (resume vs listing). Listings
 * naming fewer than 3 skills lean on similarity. No resume: similarity to the search query only.
 */
export function fitScore(resume: Resume | null, l: { title: string; company: string; description: string }, sim: number): { score: number; reasons: string[]; missing: string[] } {
  const s = simScale(sim);
  if (!resume) return { score: Math.round(100 * s), reasons: ["Add your resume to see a recruiter search match based on your skills."], missing: [] };
  const { wanted, matched, coverage, missing } = skillMatch(resume, `${l.title}\n${l.company}\n${l.description}`, l.company);
  const cov = coverage ?? s;
  const kw = wanted.length >= 3 ? cov : (wanted.length * cov + 2 * s) / (wanted.length + 2);
  const reasons: string[] = [];
  if (matched.length) reasons.push(`Your resume shows ${matched.slice(0, 6).map((t) => t.term).join(", ")}.`);
  reasons.push(s >= 0.6 ? "Your experience reads close to this role." : s >= 0.3 ? "Some overlap with your experience." : "Little overlap with your experience.");
  return { score: Math.round(100 * (0.6 * kw + 0.4 * s)), reasons, missing };
}

// ---- runs ----
type SearchRow = SearchInput & { id: string; userId: string; sources: string[] };

/** Queue a run (one active run per search: an active one is returned as is), within JOB_SEARCH_DAILY_CAP. */
export async function requestJobSearch(userId: string, searchId: string): Promise<{ runId: string } | "daily_limit"> {
  const active = async () => (await q<{ id: string }>(`SELECT id FROM job_search_runs WHERE search_id = $1 AND status IN ('queued', 'running')`, [searchId]))[0];
  const existing = await active();
  if (existing) return { runId: existing.id };
  try {
    const r = await cappedJob({
      userId, table: "job_search_runs", cap: config.JOB_SEARCH_DAILY_CAP, queue: "job-search", failMsg: SEARCH_FAILED,
      insert: async (c) => (await c.query<{ id: string }>(`INSERT INTO job_search_runs (user_id, search_id) VALUES ($1, $2) RETURNING id`, [userId, searchId])).rows[0].id,
    });
    return r === "daily_limit" ? r : { runId: r.id };
  } catch (e) {
    const raced = await active(); // unique index: a concurrent request won
    if (raced) return { runId: raced.id };
    throw e;
  }
}

/** Worker job: fetch every usable source, filter, dedupe, cache listings, score for the user. No LLM. */
export async function runJobSearch(runId: string): Promise<void> {
  const [run] = await q<{ search_id: string; user_id: string }>(
    `UPDATE job_search_runs SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING search_id, user_id`, [runId]);
  if (!run) return;
  try {
    const [search] = await q<SearchRow>(
      `SELECT id, user_id AS "userId", query, location, remote, sources, companies FROM job_searches WHERE id = $1`, [run.search_id]);
    if (!search) throw new Error("search deleted");
    const [u] = await q<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [run.user_id]);
    const sources = SOURCES.filter((s) => search.sources.includes(s.id) && usable(s, u?.role === "owner"));
    const counts: Record<string, number | string> = {};
    const fetched = await Promise.all(sources.map(async (s) => {
      try {
        const ls = await s.fetch(search);
        counts[s.id] = ls.length;
        return ls;
      } catch (e) {
        counts[s.id] = `error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
        return [];
      }
    }));
    if (sources.length && sources.every((s) => typeof counts[s.id] === "string")) throw new Error(`all sources failed: ${JSON.stringify(counts)}`);
    const listings = dedupe(fetched.flat().filter((l) => matchesSearch(l, search))).slice(0, MAX_PER_RUN);
    counts.matched = listings.length;
    const ids = await upsertListings(listings);
    const newCount = await scoreFor(run.user_id, search, ids);
    await q(`UPDATE job_searches SET last_run_at = now(), new_count = $2 WHERE id = $1`, [search.id, newCount]);
    await q(`UPDATE job_search_runs SET status = 'ready', counts = $2, updated_at = now() WHERE id = $1`, [runId, JSON.stringify({ ...counts, new: newCount })]);
    console.log(`[jobs] run ${runId}: ${JSON.stringify(counts)}, ${newCount} new`);
  } catch (e) {
    console.error(`[jobs] run ${runId} failed:`, e);
    await q(`UPDATE job_search_runs SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`,
      [runId, SEARCH_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}

/** Upsert into the global cache (embedding new ones); returns the canonical listing id per dedupe key (oldest row). */
export async function upsertListings(ls: ListingIn[]): Promise<string[]> {
  const keys: string[] = [];
  const needEmbed: { id: string; text: string }[] = [];
  for (const l of ls) {
    const k = dedupeKey(l);
    keys.push(k);
    const [row] = await q<{ id: string; missing: boolean }>(
      `INSERT INTO job_listings (source, external_id, title, company, location, remote, salary, url, description, posted_at, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (source, external_id) DO UPDATE SET title = EXCLUDED.title, company = EXCLUDED.company, location = EXCLUDED.location,
         remote = EXCLUDED.remote, salary = EXCLUDED.salary, url = EXCLUDED.url, description = EXCLUDED.description,
         posted_at = EXCLUDED.posted_at, dedupe_key = EXCLUDED.dedupe_key, fetched_at = now()
       RETURNING id, embedding IS NULL AS missing`,
      [l.source, l.externalId, l.title.slice(0, 300), l.company.slice(0, 200), l.location?.slice(0, 200) ?? null, l.remote, l.salary?.slice(0, 120) ?? null,
        l.url, l.description.slice(0, 8000), l.postedAt, k],
    );
    if (row.missing) needEmbed.push({ id: row.id, text: `${l.title}. ${l.description.slice(0, 1200)}` });
  }
  const vecs = needEmbed.length ? await embed(needEmbed.map((x) => x.text)) : [];
  for (const [i, x] of needEmbed.entries()) await q(`UPDATE job_listings SET embedding = $2 WHERE id = $1`, [x.id, toVec(vecs[i])]);
  if (!keys.length) return [];
  const rows = await q<{ id: string }>(
    `SELECT DISTINCT ON (dedupe_key) id FROM job_listings WHERE dedupe_key = ANY($1) ORDER BY dedupe_key, created_at, id`, [[...new Set(keys)]]);
  return rows.map((r) => r.id);
}

/** Score listings for a user and link them to the search; returns how many are new to this user. */
async function scoreFor(userId: string, search: SearchRow, listingIds: string[]): Promise<number> {
  if (!listingIds.length) return 0;
  const { resume } = await getResume(userId);
  const [vec] = await embed([resume ? resumeText(resume).slice(0, 4000) : search.query]);
  const rows = await q<{ id: string; title: string; company: string; description: string; sim: number | null }>(
    `SELECT id, title, company, description, 1 - (embedding <=> $2::vector) AS sim FROM job_listings WHERE id = ANY($1)`, [listingIds, toVec(vec)]);
  let fresh = 0;
  for (const r of rows) {
    const f = fitScore(resume, r, r.sim ?? 0);
    const [m] = await q<{ inserted: boolean }>(
      `INSERT INTO job_matches (user_id, listing_id, score, reasons, missing) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, listing_id) DO UPDATE SET score = EXCLUDED.score, reasons = EXCLUDED.reasons, missing = EXCLUDED.missing
       RETURNING (xmax = 0) AS inserted`, [userId, r.id, f.score, f.reasons, f.missing]);
    if (m.inserted) fresh++;
    await q(`INSERT INTO job_search_hits (search_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [search.id, r.id]);
  }
  return fresh;
}

/** Daily worker job: purge listings older than 45 days, then rerun every daily search. */
export async function dailyJobSearches(): Promise<void> {
  const purged = await q(`DELETE FROM job_listings WHERE fetched_at < now() - interval '45 days' RETURNING 1`);
  const searches = await q<{ id: string; user_id: string }>(`SELECT id, user_id FROM job_searches WHERE daily`);
  let queued = 0;
  for (const s of searches) {
    try {
      if ((await requestJobSearch(s.user_id, s.id)) !== "daily_limit") queued++;
    } catch (e) {
      console.warn(`[jobs] daily ${s.id}:`, e);
    }
  }
  console.log(`[jobs] daily: purged ${purged.length} old listings, queued ${queued}/${searches.length} searches`);
}

export const SEARCH_COLS = `id, query, location, remote, sources, companies, daily, last_run_at AS "lastRunAt", new_count AS "newCount"`;
