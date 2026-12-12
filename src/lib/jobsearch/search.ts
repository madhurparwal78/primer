import { q, toVec } from "@/lib/db";
import { config } from "@/lib/config";
import { embed } from "@/lib/embed";
import type { PoolClient } from "pg";
import { defineJob } from "@/lib/jobs";
import { getResume, resumeText } from "@/lib/resume";
import { canonSkill, listingSkills, resumeHas } from "@/lib/skills";
import { getProfile } from "@/lib/profile";
import type { CareerLevel, CareerProfile, Resume } from "@/lib/types";
import { INDIA_COMPANIES, SOURCES, usable, type ListingIn, type SearchInput } from "./sources";
import { padded } from "@/lib/text";

const SEARCH_FAILED = "Couldn't reach any job source right now. Try again in a few minutes.";
const MAX_PER_RUN = 300;

// ---- filtering (sources without a query param return whole feeds): title relevance + location/region, before scoring ----
const normWords = (s: string) => ` ${s.toLowerCase().replace(/\b(front|back|full)[\s-]+(end|stack)\b/g, "$1$2").replace(/[^\p{L}\p{N}+#]+/gu, " ").trim()} `;
const SYNONYMS: string[][] = [["developer", "engineer", "dev", "programmer"], ["frontend", "ui"], ["devops", "sre"], ["ml", "machine learning"]];
const QUERY_STOP = new Set("a an and or the of in for at to with job jobs role remote".split(" "));
const variants = (w: string) => SYNONYMS.find((g) => g.includes(w)) ?? [w];
const REMOTEISH = /\b(remote|anywhere|worldwide|distributed)\b/i;

/**
 * Role families whose titles vary more than word overlap catches: a query naming one accepts any title in the family.
 * ML/DS: ML Engineer, MLE, Data Scientist, Applied/Research Scientist, AI Engineer, NLP/CV engineer, MLOps.
 */
const ROLE_GROUPS: { query: RegExp; title: RegExp; noun: RegExp; not?: RegExp; like: string[] }[] = [
  { query: /\b(machine learning|ml|mle|ai|data scien\w*|applied scien\w*|deep learning|nlp|computer vision|mlops|llm)\b/i,
    title: /\b(machine[- ]learning|ml|mle|mlops|ai|a\.i\.|artificial intelligence|data scien\w*|applied scien\w*|research scien\w*|deep learning|nlp|computer vision|llm|gen ?ai|generative ai)\b/i,
    noun: /\b(engineers?|scientists?|developer|researcher|architect|specialist|mle|lead|modell?er)\b/i,
    not: /\b(security|annotat\w*|label(l)?ing|labell?er|trainer|tutor|rater|evaluator|sales|account (executive|manager)|recruiter|marketing)\b/i,
    like: ["machinelearning", "ml", "ai", "artificialintelligence", "datascien", "appliedscien", "researchscien", "deeplearning", "nlp", "computervision", "llm"] },
  { query: /\b(data|business|product|bi|analytics) analyst\b/i, title: /\b(analyst|analytics)\b/i, noun: /./, not: /\b(security|soc|threat|financial|credit)\b/i, like: ["analy"] },
];

// Region eligibility of remote listings: restrictions named in the location field or the description.
const INDIA_RE = /\b(india|indian|bengaluru|bangalore|hyderabad|pune|chennai|mumbai|delhi|ncr|noida|gurgaon|gurugram|kolkata|ahmedabad|kochi|jaipur)\b/i;
const OPEN_RE = /\b(worldwide|anywhere|global(ly)?|apac|asia|asia[- ]pacific|all countries|any (country|location)|international)\b/i;
const PLACE = "us|u\\.s\\.|usa|united states|america|canada|eu|europe|european union|uk|united kingdom|latam|latin america|north america|americas|emea|germany|france|spain|portugal|poland|brazil|mexico|australia|new zealand|philippines|israel|netherlands|ireland|south africa|nigeria|argentina|colombia";
const NOT_A_PLACE = /\b(remote|hybrid|on-?site|in-?office|full[- ]?time|part[- ]?time|contract|distributed|work from home|wfh|flexible|or|and|only|based|first|friendly|location)\b/gi;
const RESTRICTED_DESC = new RegExp(
  `\\b(?:(?:${PLACE})[- ](?:only|based)|(?:must|need to|required to|should) (?:be )?(?:located|based|resid(?:e|ing)|liv(?:e|ing)) (?:in|within) (?:the )?(?:${PLACE})\\b|` +
  `(?:${PLACE}) ?[-–] ?remote\\b|remote (?:eligible )?(?:in|within|from) (?:the )?(?:${PLACE})\\b|must live in a (?:u\\.?s\\.? )?state\\b|` +
  `only (?:open to|hiring|accepting|considering)[^.\\n]{0,40}\\b(?:${PLACE})\\b|(?:authori[sz]ed|eligible|legally able) to work in (?:the )?(?:${PLACE})\\b)`, "i");

/**
 * Can someone in `region` take this listing? India: a location naming India/APAC/worldwide is in; a location naming only
 * other places ("Remote (US/Canada)", "EU only") is out; a bare "Remote" is out when the description restricts it to
 * other places. "global" (or unknown) region: everything is in.
 */
export function regionEligible(l: Pick<ListingIn, "location" | "description">, region: string | null | undefined): boolean {
  if (region !== "india") return true;
  const loc = l.location ?? "";
  if (INDIA_RE.test(loc) || OPEN_RE.test(loc)) return true;
  if (loc.replace(NOT_A_PLACE, "").replace(/[^\p{L}]+/gu, "").length >= 2) return false; // names only other places
  const desc = l.description.slice(0, 6000);
  return !RESTRICTED_DESC.test(desc) || /\b(remote|located|based|living|resid\w+|work from|hiring|candidates)\b[^.\n]{0,40}\b(india|apac|asia|worldwide|anywhere in the world)\b/i.test(desc);
}

const CITY_ALIASES: string[][] = [["bengaluru", "bangalore"], ["gurugram", "gurgaon"], ["mumbai", "bombay"], ["chennai", "madras"], ["delhi", "new delhi", "ncr"], ["kolkata", "calcutta"]];
const cityNames = (place: string) => CITY_ALIASES.find((g) => g.includes(place)) ?? [place];

/** Does the title name the role searched for? A role family match, else every query word in title+description and one in the title. */
export function titleRelevant(l: Pick<ListingIn, "title" | "description">, query: string): boolean {
  const group = ROLE_GROUPS.find((g) => g.query.test(query));
  if (group) return group.title.test(l.title) && group.noun.test(l.title) && !group.not?.test(l.title);
  const words = normWords(query).trim().split(" ").filter((w) => w && !QUERY_STOP.has(w));
  const title = normWords(l.title);
  const all = normWords(`${l.title} ${l.description}`);
  const has = (hay: string, w: string) => variants(w).some((v) => hay.includes(` ${v} `));
  return !words.length || (words.every((w) => has(all, w)) && words.some((w) => has(title, w)));
}

/**
 * SQL prefilter for titleRelevant: substrings one of which the title, lowercased with every non-letter/digit removed,
 * must contain. A superset of titleRelevant (it stays the authority); [] = no prefilter.
 */
export function titlePrefilter(query: string): string[] {
  const strip = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, "");
  const group = ROLE_GROUPS.find((g) => g.query.test(query));
  if (group) return group.like;
  return normWords(query).trim().split(" ").filter((w) => w && !QUERY_STOP.has(w)).flatMap(variants).map(strip).filter(Boolean);
}

/** Title relevance, then remote/location, then region eligibility (region: the user's, "india" | "global" | null). */
export function matchesSearch(l: ListingIn, s: Pick<SearchInput, "query" | "location" | "remote">, region: string | null = null): boolean {
  if (!titleRelevant(l, s.query)) return false;
  const loc = (l.location ?? "").toLowerCase();
  const remote = l.remote === true || REMOTEISH.test(loc);
  if (s.remote) return remote && regionEligible(l, region);
  if (!s.location?.trim()) return !remote || regionEligible(l, region);
  const place = s.location.split(",")[0].trim().toLowerCase();
  if (cityNames(place).some((c) => loc.includes(c))) return true;
  // The country itself ("India", "Remote - India") counts for a city in it; other remote roles only when eligible.
  if (region === "india" && INDIA_RE.test(place) && /\bindia\b/.test(loc) && !INDIA_RE.test(loc.replace(/\bindia\b/g, ""))) return true;
  return remote && regionEligible(l, region);
}

/** The user's region for a search: an Indian location → india; another location → global; else the profile's region. */
export const searchRegion = (s: Pick<SearchInput, "location">, profileRegion: string | null | undefined): string | null =>
  s.location?.trim() ? (INDIA_RE.test(s.location) ? "india" : "global") : profileRegion ?? null;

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
  const lower = padded(text);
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

// ---- level and region fit ----
const LEVEL_YEARS: Record<CareerLevel, number> = { fresher: 0, mid: 3, senior: 6, staff: 10, manager: 8 };
const YEARS = /(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*\+?\s*)?(?:years?|yrs?)\b([^.\n]{0,60})/gi;
/** Minimum years of experience a listing asks for (the largest "N+ years ... experience" it states), or null. */
export function yearsRequired(text: string): number | null {
  let best: number | null = null;
  for (const m of text.matchAll(YEARS)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index);
    if (!/experience|exp\b/i.test(`${before} ${m[3]}`) || /\b(old|ago|warranty|history|track record of)\b/i.test(before)) continue;
    const n = Number(m[1]);
    if (n > 0 && n <= 20) best = Math.max(best ?? 0, n);
  }
  return best;
}
export const TITLE_SENIOR = /\b(senior|sr\.?|lead|staff|principal|head|director|vp|architect)\b/i;
export const TITLE_STAFF = /\b(staff|principal|head|director|vp|distinguished)\b/i;
export const TITLE_JUNIOR = /\b(junior|jr\.?|intern(ship)?|graduate|entry[- ]level|trainee|fresher|associate)\b/i;
export type FitProfile = Pick<CareerProfile, "level" | "region"> & { yearsExperience?: number | null };

/** Multiplier (<= 1) and reasons for how well a listing's level and location suit the profile. */
export function levelRegionFit(p: FitProfile, l: { title: string; description: string; location?: string | null; remote?: boolean | null }): { factor: number; reasons: string[] } {
  const years = p.yearsExperience ?? LEVEL_YEARS[p.level];
  const reasons: string[] = [];
  let factor = 1;
  const req = yearsRequired(`${l.title}\n${l.description}`);
  if (req != null && req - years >= 3) { factor *= 0.6; reasons.push(`Asks for ${req}+ years; you have about ${years}.`); }
  else if (req != null && req - years >= 1.5) { factor *= 0.85; reasons.push(`Asks for ${req}+ years; you have about ${years}: a stretch.`); }
  else if (req != null) reasons.push(`Asks for ${req}+ years: in line with your ${years}.`);
  const junior = p.level === "fresher" || (p.level === "mid" && years < 4);
  if (TITLE_STAFF.test(l.title) && (p.level === "fresher" || p.level === "mid")) { factor *= 0.65; if (req == null) reasons.push("A staff/principal-level title: well above your level."); }
  else if (TITLE_SENIOR.test(l.title) && junior) { factor *= 0.85; if (req == null) reasons.push("A senior title: likely a stretch."); }
  else if (TITLE_JUNIOR.test(l.title) && /^(senior|staff|manager)$/.test(p.level)) { factor *= 0.8; reasons.push("A junior title: below your level."); }
  if (p.region === "india") {
    const loc = l.location ?? "";
    const remote = l.remote === true || REMOTEISH.test(loc);
    if (INDIA_RE.test(loc)) reasons.push(remote ? "Remote, open to India." : "Based in India.");
    else if (remote) { factor *= 0.9; reasons.push("Open worldwide: check time-zone overlap; expect more applicants."); }
    else if (!remote && loc && !OPEN_RE.test(loc)) { factor *= 0.5; reasons.push(`On-site outside India (${loc.slice(0, 60)}).`); }
  }
  return { factor, reasons };
}

/**
 * Recruiter search match: 60% skill coverage (skillMatch) + 40% embedding similarity (resume vs listing), times the
 * level/region fit when the user has a career profile. Listings naming fewer than 3 skills lean on similarity. No
 * resume: similarity to the search query only.
 */
export function fitScore(resume: Resume | null, l: { title: string; company: string; description: string; location?: string | null; remote?: boolean | null }, sim: number, profile?: FitProfile | null): { score: number; reasons: string[]; missing: string[] } {
  const s = simScale(sim);
  const fit = profile ? levelRegionFit(profile, l) : { factor: 1, reasons: [] };
  if (!resume) return { score: Math.round(100 * s * fit.factor), reasons: ["Add your resume to see a recruiter search match based on your skills.", ...fit.reasons], missing: [] };
  const { wanted, matched, coverage, missing } = skillMatch(resume, `${l.title}\n${l.company}\n${l.description}`, l.company);
  const cov = coverage ?? s;
  const kw = wanted.length >= 3 ? cov : (wanted.length * cov + 2 * s) / (wanted.length + 2);
  const reasons: string[] = [];
  if (matched.length) reasons.push(`Your resume shows ${matched.slice(0, 6).map((t) => t.term).join(", ")}.`);
  reasons.push(s >= 0.6 ? "Your experience reads close to this role." : s >= 0.3 ? "Some overlap with your experience." : "Little overlap with your experience.");
  return { score: Math.round(100 * (0.6 * kw + 0.4 * s) * fit.factor), reasons: [...reasons, ...fit.reasons], missing };
}

// ---- runs ----
type SearchRow = SearchInput & { id: string; userId: string; sources: string[] };

/** Queue a run (one active run per search: an active one is returned as is), within JOB_SEARCH_DAILY_CAP. */
export async function requestJobSearch(userId: string, searchId: string): Promise<{ runId: string } | "daily_limit"> {
  const active = { where: "search_id = $2", params: [searchId] };
  const insert = async (c: PoolClient) => (await c.query<{ id: string }>(`INSERT INTO job_search_runs (user_id, search_id) VALUES ($1, $2) RETURNING id`, [userId, searchId])).rows[0].id;
  try {
    const r = await searchJob.request(userId, insert, active);
    return r === "daily_limit" ? r : { runId: r.id };
  } catch (e) {
    const [raced] = await q<{ id: string }>(`SELECT id FROM job_search_runs WHERE search_id = $1 AND status IN ('queued', 'running')`, [searchId]); // unique index: a concurrent request won
    if (raced) return { runId: raced.id };
    throw e;
  }
}

/** Run job: fetch every usable source, filter, dedupe, cache listings, score for the user. No LLM. */
export const searchJob = defineJob<{ search_id: string; user_id: string }>({
  table: "job_search_runs", queue: "job-search", tag: "jobs", cap: () => config.JOB_SEARCH_DAILY_CAP, failMsg: SEARCH_FAILED, claim: "search_id, user_id", llm: "none",
  work: async (run, runId) => {
    const [search] = await q<SearchRow>(
      `SELECT id, user_id AS "userId", query, location, remote, sources, companies FROM job_searches WHERE id = $1`, [run.search_id]);
    if (!search) throw new Error("search deleted");
    const [u] = await q<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [run.user_id]);
    const sources = SOURCES.filter((s) => search.sources.includes(s.id) && usable(s, u?.role === "owner"));
    const profile = await getProfile(run.user_id);
    const region = searchRegion(search, profile?.region);
    // India-region users also get the curated India company boards, after the ones they added.
    const seen = new Set(search.companies.map((c) => `${c.ats}:${c.slug}`));
    const input: SearchInput = { ...search, companies: [...search.companies, ...(region === "india" ? INDIA_COMPANIES.filter((c) => !seen.has(`${c.ats}:${c.slug}`)) : [])] };
    const counts: Record<string, number | string> = {};
    const fetched = await Promise.all(sources.map(async (s) => {
      try {
        const ls = await s.fetch(input, region);
        counts[s.id] = ls.length;
        return ls;
      } catch (e) {
        counts[s.id] = `error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
        return [];
      }
    }));
    if (sources.length && sources.every((s) => typeof counts[s.id] === "string")) throw new Error(`all sources failed: ${JSON.stringify(counts)}`);
    const listings = dedupe(fetched.flat().filter((l) => matchesSearch(l, search, region))).slice(0, MAX_PER_RUN);
    counts.matched = listings.length;
    const ids = await upsertListings(listings);
    const newCount = await scoreFor(run.user_id, search, ids, profile && { ...profile, region: (region ?? profile.region) as CareerProfile["region"] });
    await q(`UPDATE job_searches SET last_run_at = now(), new_count = $2 WHERE id = $1`, [search.id, newCount]);
    console.log(`[jobs] run ${runId}: ${JSON.stringify(counts)}, ${newCount} new`);
    return { counts: JSON.stringify({ ...counts, new: newCount }) };
  },
});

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
async function scoreFor(userId: string, search: SearchRow, listingIds: string[], profile: FitProfile | null): Promise<number> {
  if (!listingIds.length) return 0;
  const { resume } = await getResume(userId);
  const [vec] = await embed([resume ? resumeText(resume).slice(0, 4000) : search.query]);
  const rows = await q<{ id: string; title: string; company: string; description: string; location: string | null; remote: boolean | null; sim: number | null }>(
    `SELECT id, title, company, description, location, remote, 1 - (embedding <=> $2::vector) AS sim FROM job_listings WHERE id = ANY($1)`, [listingIds, toVec(vec)]);
  let fresh = 0;
  for (const r of rows) {
    const f = fitScore(resume, r, r.sim ?? 0, profile);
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
