import { q } from "@/lib/db";
import { cached, peekCached } from "@/lib/cache";
import { config } from "@/lib/config";
import { blueprintVariant } from "@/lib/blueprints";
import { listingSkills, termPattern } from "@/lib/skills";
import { plural } from "@/lib/text";
import { dedupe, matchesSearch, titlePrefilter, upsertListings } from "@/lib/jobsearch/search";
import { INDIA_COMPANIES, SOURCES, usable, type ListingIn, type SearchInput } from "@/lib/jobsearch/sources";
import { fetchHn } from "@/lib/connectors/hn";
import { fetchArxiv } from "@/lib/connectors/arxiv";
import type { CareerProfile, Region, RoleFamily } from "@/lib/types";

/**
 * Skill demand for a role from the cached job listings (no LLM). A posting matches when its title is relevant to the role
 * query (the job search's titleRelevant) and someone in the region can take it; one job posted on two sources counts once.
 * Thresholds (honest, not tuned):
 * - MIN_SAMPLE: a window with fewer matching postings gets a "small sample" note and no change figures.
 * - MIN_POSTINGS: a skill named by fewer postings is not listed (one-off mentions are noise).
 * - Change compares only with the snapshot taken ~30 days ago (no snapshot = no change figures).
 * - rising/declining: a skill named by >= MIN_TESTED postings in BOTH windows, |change| >= MIN_CHANGE_PP and a two-proportion
 *   z-test at 95% Bonferroni-corrected over the m skills tested (|z| >= zCrit(0.05 / m)).
 * The request path only reads (today's snapshot, cached listings, cached news); the daily job fetches.
 */
export const MIN_SAMPLE = 20;
export const MIN_POSTINGS = 3;
export const MIN_TESTED = 5;
export const MIN_CHANGE_PP = 5;
const ALPHA = 0.05;
const WINDOW_DAYS = 30;
const MAX_SKILLS = 25;
const MAX_ROLES_PER_DAY = 20; // ponytail: daily refresh ceiling; group roles or shard by day if active roles outgrow it

/** Default title query per family when the user hasn't named a target title (domain data, one per family). */
export const FAMILY_QUERY: Record<RoleFamily, string | null> = {
  software: "software engineer", data: "data analyst", product: "product manager", design: "product designer",
  sales: "account executive", marketing: "marketing manager", operations: "operations manager", other: null,
};

export type Role = { query: string; region: Region };
export type SkillWindow = { sampleSize: number; skills: Record<string, number> };
export type TrendSkill = { skill: string; share: number; change: number | null; postings: number };
export type NewsItem = { title: string; url: string; source: string; date: string | null; topic: string };
export type Trends = { asOf: string; sampleSize: number; skills: TrendSkill[]; rising: string[]; declining: string[]; news: NewsItem[]; notes: string[] };

export const roleKey = (r: Role) => `${r.query.toLowerCase().replace(/\s+/g, " ").trim()}|${r.region}`;
/** The role a profile aims at, or null when neither a title nor a family default names one. */
export const profileRole = (p: Pick<CareerProfile, "roleFamily" | "roleTitle" | "region">): Role | null => {
  const query = p.roleTitle?.trim() || FAMILY_QUERY[p.roleFamily];
  return query ? { query, region: p.region } : null;
};
// India: listings located in India, or remote ones open to India (the job search's own rule); global: everything.
const search = (r: Role): Pick<SearchInput, "query" | "location" | "remote"> => ({ query: r.query, location: r.region === "india" ? "India" : null, remote: false });

/** Postings per skill (lexicon skills only, the company's own name ignored) over matching postings. */
export function skillWindow(postings: Pick<ListingIn, "title" | "company" | "description">[]): SkillWindow {
  const skills: Record<string, number> = {};
  for (const p of postings) for (const t of listingSkills(`${p.title}\n${p.description}`, p.company)) if (t.lexicon) skills[t.term] = (skills[t.term] ?? 0) + 1;
  return { sampleSize: postings.length, skills };
}

const pct = (n: number, d: number) => (d ? (100 * n) / d : 0);
const round1 = (x: number) => Math.round(x * 10) / 10;
// Abramowitz-Stegun 7.1.26 (|error| < 1.5e-7).
const erf = (x: number) => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  return Math.sign(x) * (1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
};
/** Two-sided critical z: P(|Z| > z) = alpha (bisection). */
export function zCrit(alpha: number): number {
  let lo = 0, hi = 10;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (1 - erf(mid / Math.SQRT2) > alpha) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
function zScore(c1: number, n1: number, c2: number, n2: number): number {
  const p = (c1 + c2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se ? (c1 / n1 - c2 / n2) / se : 0;
}

/** Shares now, change in percentage points vs the ~30-day-old snapshot (null without one, or when either window is below MIN_SAMPLE). */
export function compareWindows(cur: SkillWindow, prev: SkillWindow | null): Pick<Trends, "sampleSize" | "skills" | "rising" | "declining" | "notes"> {
  const comparable = !!prev && cur.sampleSize >= MIN_SAMPLE && prev.sampleSize >= MIN_SAMPLE;
  const rows = Object.entries(cur.skills).filter(([, n]) => n >= MIN_POSTINGS)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_SKILLS);
  const skills = rows.map(([skill, postings]) => ({
    skill, postings, share: round1(pct(postings, cur.sampleSize)),
    change: comparable ? round1(pct(postings, cur.sampleSize) - pct(prev!.skills[skill] ?? 0, prev!.sampleSize)) : null,
  }));
  const tested = !comparable ? [] : Object.keys(cur.skills).filter((s) => cur.skills[s] >= MIN_TESTED && (prev!.skills[s] ?? 0) >= MIN_TESTED)
    .map((s) => ({ s, d: pct(cur.skills[s], cur.sampleSize) - pct(prev!.skills[s], prev!.sampleSize), z: zScore(cur.skills[s], cur.sampleSize, prev!.skills[s], prev!.sampleSize) }));
  const z = tested.length ? zCrit(ALPHA / tested.length) : Infinity;
  const moved = (sign: 1 | -1) => tested.filter((x) => sign * x.d >= MIN_CHANGE_PP && sign * x.z >= z)
    .sort((a, b) => sign * (b.d - a.d) || a.s.localeCompare(b.s)).map((x) => x.s);
  const notes = [
    `Based on ${plural(cur.sampleSize, "matching posting")} from the last ${WINDOW_DAYS} days in Primer's job cache (the job sources Primer searches, not the whole market).`,
    ...(cur.sampleSize < MIN_SAMPLE ? [`Small sample (fewer than ${MIN_SAMPLE} postings): treat these shares as rough.`] : []),
    ...(!prev ? [`No snapshot from ${WINDOW_DAYS} days ago for this role yet, so there is no change figure.`]
      : !comparable ? [`The snapshot from ${WINDOW_DAYS} days ago had ${plural(prev.sampleSize, "matching posting")}: too few to compare.`]
      : [`Change compares with the ${plural(prev.sampleSize, "posting")} of ${WINDOW_DAYS} days ago; rising/declining needs ${MIN_CHANGE_PP}+ points, ${MIN_TESTED}+ postings in both windows and 95% confidence corrected for the ${plural(tested.length, "skill")} tested.`]),
  ];
  return { sampleSize: cur.sampleSize, skills, rising: moved(1), declining: moved(-1), notes };
}

/** Matching, deduped postings whose post date (or first sighting) is within the last WINDOW_DAYS, prefiltered in SQL by title. */
async function postings(r: Role): Promise<ListingIn[]> {
  const like = titlePrefilter(r.query).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
  const rows = await q<ListingIn>(
    `SELECT DISTINCT ON (dedupe_key) title, company, description, location, remote, source, external_id AS "externalId", url, salary,
            posted_at AS "postedAt"
       FROM job_listings
      WHERE coalesce(posted_at, created_at) >= now() - make_interval(days => $1)
        AND (cardinality($2::text[]) = 0 OR regexp_replace(lower(title), '[^[:alnum:]+#]+', '', 'g') LIKE ANY($2::text[]))
      ORDER BY dedupe_key, created_at`, [WINDOW_DAYS, like]);
  const s = search(r);
  return rows.filter((l) => matchesSearch(l, s, r.region));
}

const snapshot = async (r: Role, sql: string): Promise<SkillWindow | null> =>
  (await q<SkillWindow>(`SELECT sample_size AS "sampleSize", skills FROM role_skill_snapshots WHERE role_key = $1 AND ${sql} LIMIT 1`, [roleKey(r)]))[0] ?? null;
/** The snapshot taken ~30 days ago (±3), closest first; there is no fallback window. */
const previousWindow = (r: Role) => snapshot(r, `day BETWEEN current_date - ${WINDOW_DAYS + 3} AND current_date - ${WINDOW_DAYS - 3} ORDER BY abs(day - (current_date - ${WINDOW_DAYS}))`);
/** Today's snapshot; the first request of the day for a role takes it from the cached listings, so the scan runs once. */
const currentWindow = async (r: Role) => (await snapshot(r, "day = current_date")) ?? snapshotRole(r);

export async function roleTrends(r: Role): Promise<Trends> {
  const [cur, prev, news] = await Promise.all([currentWindow(r), previousWindow(r), cachedNews(r)]);
  const t = compareWindows(cur, prev);
  return { asOf: new Date().toISOString(), ...t, news, notes: [...t.notes, ...(news.length ? [] : ["News refreshes daily for active roles; none is cached for this role yet."])] };
}

// ---- news: fetched by the daily job only (newest items for the role and its top skills), read from the cache on requests ----
const NEWS_KEY = "trends:news", NEWS_TTL_DAYS = 2, MAX_NEWS = 12;
const GH_TOPIC = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
async function githubTrending(topic: string): Promise<NewsItem[]> {
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const params = new URLSearchParams({ q: `topic:${GH_TOPIC(topic)} pushed:>${since}`, sort: "stars", order: "desc", per_page: "5" });
  const res = await fetch(`https://api.github.com/search/repositories?${params}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "primer/0.1", ...(config.GITHUB_TOKEN ? { authorization: `Bearer ${config.GITHUB_TOKEN}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  const body = (await res.json()) as { items?: { full_name: string; html_url: string; description: string | null; pushed_at?: string }[] };
  return (body.items ?? []).map((x) => ({ title: x.description ? `${x.full_name}: ${x.description}`.slice(0, 200) : x.full_name, url: x.html_url, source: "github", date: x.pushed_at ?? null, topic }));
}

// Words that say nothing about the topic ("machine learning engineer" -> machine, learning).
const GENERIC = new Set("a an and or the of in for at to with engineer engineers developer manager analyst specialist associate consultant senior junior sr jr lead staff principal head intern".split(" "));
const TOPIC_TAGGED = new Set(["github"]); // found by the repo's topic tag, not by text search
/** Keep items whose title names every distinctive word of their topic (drops off-domain arXiv papers and generic news). Pure. */
export const relevantNews = (items: NewsItem[]): NewsItem[] => items.filter((x) => TOPIC_TAGGED.has(x.source) ||
  x.topic.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).filter((w) => w && !GENERIC.has(w)).every((w) => termPattern(w).test(x.title)));

/** Daily job: HN for the role and its 3 most-asked skills, GitHub topics for the skills, arXiv for research-leaning roles; cached per role. */
async function refreshNews(r: Role, top: string[]): Promise<number> {
  const safe = (label: string, f: () => Promise<NewsItem[]>) => f().catch((e) => { console.warn(`[trends] news ${label}:`, e instanceof Error ? e.message : e); return [] as NewsItem[]; });
  const lists = await Promise.all([
    safe("hn", async () => (await Promise.all([r.query, ...top].map(async (t) => (await fetchHn(t, 5, { fresh: true })).map((x) => ({ title: x.title, url: x.url, source: "hn", date: x.publishedAt ?? null, topic: t }))))).flat()),
    safe("github", async () => (await Promise.all(top.map(githubTrending))).flat()),
    ...(blueprintVariant(r.query) ? [safe("arxiv", async () => (await fetchArxiv(r.query, 10, { fresh: true })).map((x) => ({ title: x.title, url: x.url, source: "arxiv", date: x.publishedAt ?? null, topic: r.query })))] : []),
  ]);
  const seen = new Set<string>();
  const items = relevantNews(lists.flat()).filter((x) => !seen.has(x.url) && !!seen.add(x.url)).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, MAX_NEWS);
  if (!items.length) return 0; // sources down or quiet: keep the cached news until it expires
  return (await cached<NewsItem>(NEWS_KEY, roleKey(r), async () => items, 0)).length;
}

/** Request path: the daily job's news for the role, never a fetch. */
const cachedNews = async (r: Role) => relevantNews((await peekCached<NewsItem>(NEWS_KEY, roleKey(r), NEWS_TTL_DAYS)) ?? []);

// ---- daily job: refresh listings for every active profile's role, snapshot its skills, warm the news cache ----
/** Roles of profiles whose user was active in the last 30 days (signed in, interacted, or edited the profile). */
export async function activeRoles(): Promise<Role[]> {
  const rows = await q<{ data: CareerProfile }>(
    `SELECT cp.data FROM career_profiles cp
      WHERE cp.updated_at > now() - interval '30 days'
         OR EXISTS (SELECT 1 FROM interactions i WHERE i.user_id = cp.user_id AND i.created_at > now() - interval '30 days')
         OR EXISTS (SELECT 1 FROM "session" s WHERE s."userId" = cp.user_id AND s."updatedAt" > now() - interval '30 days')
      ORDER BY cp.updated_at DESC`);
  const byKey = new Map<string, Role>();
  for (const r of rows.map((x) => profileRole(x.data))) if (r && !byKey.has(roleKey(r))) byKey.set(roleKey(r), r);
  // Stalest snapshot first (never snapshotted before all), so a daily cap rotates through every role.
  const last = new Map((await q<{ role_key: string; day: string }>(
    `SELECT role_key, max(day)::text AS day FROM role_skill_snapshots WHERE role_key = ANY($1) GROUP BY role_key`, [[...byKey.keys()]])).map((x) => [x.role_key, x.day]));
  return [...byKey.entries()].sort(([a], [b]) => (last.get(a) ?? "").localeCompare(last.get(b) ?? "")).map(([, r]) => r);
}

/** Fetch the role through the job search's public sources (their own caches and per-host pacing apply), cache matches. */
async function refreshListings(r: Role): Promise<number> {
  const input: SearchInput = { ...search(r), companies: r.region === "india" ? INDIA_COMPANIES : [] };
  const fetched = await Promise.all(SOURCES.filter((s) => usable(s, false)).map((s) => s.fetch(input, r.region).catch((e) => {
    console.warn(`[trends] ${s.id}:`, e instanceof Error ? e.message : e);
    return [];
  })));
  const ls = dedupe(fetched.flat().filter((l) => matchesSearch(l, input, r.region)));
  await upsertListings(ls);
  return ls.length;
}

export async function snapshotRole(r: Role): Promise<SkillWindow> {
  const w = skillWindow(await postings(r));
  await q(`INSERT INTO role_skill_snapshots (role_key, day, sample_size, skills) VALUES ($1, current_date, $2, $3)
           ON CONFLICT (role_key, day) DO UPDATE SET sample_size = EXCLUDED.sample_size, skills = EXCLUDED.skills`,
  [roleKey(r), w.sampleSize, JSON.stringify(w.skills)]);
  return w;
}

export async function dailyTrends(): Promise<void> {
  const roles = (await activeRoles()).slice(0, MAX_ROLES_PER_DAY);
  for (const r of roles) {
    try {
      const fetched = await refreshListings(r);
      const w = await snapshotRole(r);
      const top = Object.entries(w.skills).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([k]) => k);
      const news = await refreshNews(r, top);
      console.log(`[trends] ${roleKey(r)}: ${fetched} fetched, ${w.sampleSize} in window, ${news} news items`);
    } catch (e) {
      console.warn(`[trends] ${roleKey(r)}:`, e);
    }
  }
}
