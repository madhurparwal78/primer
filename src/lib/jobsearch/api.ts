import { z } from "zod";
import { q } from "@/lib/db";
import { apiError } from "@/lib/http";
import type { SessionUser } from "@/lib/session";
import type { JobFacets, JobListing, JobMatch, ResultsResponse, Seniority, UnknownFacet, WorkMode, YearsBucket } from "@/lib/types";
import { facetsOf, isCached, yearsBucket } from "./facets";
import { DEFAULT_SOURCES, SOURCES } from "./sources";

const Company = z.object({ ats: z.enum(["greenhouse", "lever", "ashby"]), slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/) });
/** PATCH body; POST requires query. */
export const SearchBody = z.object({
  query: z.string().trim().min(2).max(120),
  location: z.string().trim().max(120).nullable().optional().transform((v) => v || null),
  remote: z.boolean().optional(),
  sources: z.array(z.string()).max(20).optional(),
  companies: z.array(Company).max(20).optional(),
  daily: z.boolean().optional(),
}).partial({ query: true });
export const SEARCH_FIELDS = {
  query: "Type what job you're looking for (2-120 characters).",
  location: "The location can be up to 120 characters.",
  sources: "Pick sources from the list.",
  companies: "Add up to 20 company boards: Greenhouse, Lever or Ashby, with the board's name from its URL.",
};
export const MAX_SEARCHES = 20;

/** Unknown sources → 400; owner-only sources for anyone else → 403. Defaults to every default-on source. */
export function checkSources(user: SessionUser, sources: string[] | undefined): { sources: string[] } | { response: Response } {
  if (!sources) return { sources: DEFAULT_SOURCES };
  const known = new Map(SOURCES.map((s) => [s.id, s]));
  if (sources.some((s) => !known.has(s))) return { response: apiError("invalid_sources", 400, SEARCH_FIELDS.sources) };
  if (user.role !== "owner" && sources.some((s) => known.get(s)!.ownerOnly)) {
    return { response: apiError("owner_only", 403, "Only the owner of this Primer can use that source.") };
  }
  return { sources: [...new Set(sources)] };
}

type MatchRow = { id: string; source: string; title: string; company: string; location: string | null; remote: boolean | null; salary: string | null;
  url: string; description: string; posted_at: Date | null; fetched_at: Date; score: number; reasons: string[]; missing: string[]; status: JobMatch["status"]; application_id: string | null };
/** `description` is the first 600 characters; facetsOf needs the full text on a cache miss (withFullText). */
export const MATCH_SELECT = `SELECT l.id, l.source, l.title, l.company, l.location, l.remote, l.salary, l.url, left(l.description, 600) AS description, l.posted_at,
  l.fetched_at, m.score, m.reasons, m.missing, m.status, m.application_id FROM job_matches m JOIN job_listings l ON l.id = m.listing_id`;
const facetListing = (r: MatchRow) => ({ ...r, fetchedAt: r.fetched_at });
export const toMatch = (r: MatchRow, currency?: string): JobMatch => ({
  listing: { id: r.id, source: r.source, title: r.title, company: r.company, location: r.location, remote: r.remote, salary: r.salary,
    url: r.url, description: r.description, postedAt: r.posted_at?.toISOString() ?? null } satisfies JobListing,
  score: r.score, reasons: r.reasons, missing: r.missing, status: r.status, applicationId: r.application_id, facets: facetsOf(facetListing(r), currency),
});
export const matchRows = (sql: string, params: unknown[]) => q<MatchRow>(sql, params);

/** Fills the facet cache for rows not in it yet, from their full descriptions (one query). */
export async function cacheFacets(rows: MatchRow[]): Promise<void> {
  const misses = rows.filter((r) => !isCached(facetListing(r)));
  if (!misses.length) return;
  const full = new Map((await q<{ id: string; description: string }>(`SELECT id, description FROM job_listings WHERE id = ANY($1)`, [misses.map((r) => r.id)]))
    .map((r) => [r.id, r.description]));
  for (const r of misses) facetsOf({ ...facetListing(r), description: full.get(r.id) ?? r.description });
}

// ---- results filters: zod-validated query params; an invalid value is ignored ----
const WORK_MODES = ["remote", "hybrid", "onsite"] as const satisfies WorkMode[];
const SENIORITIES = ["entry", "mid", "senior", "lead"] as const satisfies Seniority[];
const UNKNOWN = ["salary", "workMode", "seniority", "years"] as const satisfies UnknownFacet[];
const BUCKETS = ["0-2", "3-5", "6+"] as const satisfies YearsBucket[];
const csv = <T extends string>(values: readonly T[]) => z.string().transform((v) => [...new Set(v.split(",").map((x) => x.trim()))].filter((x): x is T => (values as readonly string[]).includes(x)));
const Amount = z.coerce.number().int().min(0).max(1_000_000_000);
const FilterParams = {
  q: z.string().trim().min(1).max(100),
  salaryMin: Amount, salaryMax: Amount,
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((v) => v.toUpperCase()),
  workMode: csv(WORK_MODES), seniority: csv(SENIORITIES), unknown: csv(UNKNOWN),
  yearsMax: z.coerce.number().int().min(0).max(20),
  minFit: z.coerce.number().int().min(0).max(100),
};
export type ResultFilters = { [K in keyof typeof FilterParams]?: z.output<(typeof FilterParams)[K]> };
export function resultFilters(sp: URLSearchParams): ResultFilters {
  const out: Record<string, unknown> = {};
  for (const [k, schema] of Object.entries(FilterParams)) {
    const v = sp.get(k);
    const p = v == null ? null : schema.safeParse(v);
    if (p?.success) out[k] = p.data;
  }
  return out as ResultFilters;
}

type Faceted = { row: MatchRow; f: JobFacets };
const FACETS = ["q", "minFit", "salary", "workMode", "seniority", "years"] as const;
type Check = (typeof FACETS)[number];

/**
 * Applies the JS filters to rows already narrowed by status/posted, sorts, and returns the first 300 with counts.
 * A listing that doesn't state a filtered facet is dropped and counted in `hidden` (unless kept by ?unknown=);
 * hidden and facet counts are taken against every other active filter.
 */
export function filterResults(rows: MatchRow[], filters: ResultFilters, currency: string, sort: "match" | "newest"):
  Omit<ResultsResponse, "running" | "undated" | "currency"> {
  const { q: text, salaryMin, salaryMax, workMode, seniority, yearsMax, minFit } = filters;
  const unknown = new Set(filters.unknown ?? []);
  const words = text?.toLowerCase().split(/\s+/) ?? [];
  const salaryOn = salaryMin != null || salaryMax != null;
  // Per row and check: true = passes, "missing" = the listing doesn't say, "other" = salary in another currency, false = fails.
  type Verdict = boolean | "missing" | "other";
  const verdicts = (r: MatchRow, f: JobFacets): Record<Check, Verdict> => {
    const s = f.salary;
    return {
      q: !words.length || words.every((w) => `${r.title} ${r.company} ${r.location ?? ""}`.toLowerCase().includes(w)),
      minFit: minFit == null || r.score >= minFit,
      salary: !salaryOn || (!s ? (unknown.has("salary") || "missing") : s.currency !== currency ? "other"
        : (salaryMax == null || s.min <= salaryMax) && (salaryMin == null || s.max >= salaryMin)),
      workMode: !workMode?.length || (f.workMode ? workMode.includes(f.workMode) : unknown.has("workMode") || "missing"),
      seniority: !seniority?.length || (f.seniority ? seniority.includes(f.seniority) : unknown.has("seniority") || "missing"),
      years: yearsMax == null || (f.yearsAsked != null ? f.yearsAsked <= yearsMax : unknown.has("years") || "missing"),
    };
  };
  const all = rows.map((row) => { const f = facetsOf(facetListing(row), currency); return { row, f, v: verdicts(row, f) }; });
  const passesExcept = (v: Record<Check, Verdict>, skip: Check | null) => FACETS.every((k) => k === skip || v[k] === true);
  const except = (skip: Check) => all.filter((x) => passesExcept(x.v, skip));

  const hidden = { salary: 0, otherCurrency: 0, workMode: 0, seniority: 0, years: 0 };
  for (const k of ["salary", "workMode", "seniority", "years"] as const) {
    for (const x of except(k)) {
      if (x.v[k] === "missing") hidden[k]++;
      else if (x.v[k] === "other") hidden.otherCurrency++;
    }
  }
  const tally = <K extends string>(items: Faceted[], keys: readonly K[], key: (f: JobFacets) => K | null) => {
    const out = Object.fromEntries([...keys, "unknown"].map((k) => [k, 0])) as Record<K | "unknown", number>;
    for (const { f } of items) out[key(f) ?? "unknown"]++;
    return out;
  };
  const currencies: Record<string, number> = {};
  const salaryRange: Record<string, [number, number]> = {};
  for (const { f: { salary: s } } of except("salary")) {
    if (!s) continue;
    currencies[s.currency] = (currencies[s.currency] ?? 0) + 1;
    const r = salaryRange[s.currency];
    salaryRange[s.currency] = r ? [Math.min(r[0], s.min), Math.max(r[1], s.max)] : [s.min, s.max];
  }
  const kept = all.filter((x) => passesExcept(x.v, null));
  if (sort === "newest") kept.sort((a, b) => (b.row.posted_at?.getTime() ?? -Infinity) - (a.row.posted_at?.getTime() ?? -Infinity) || b.row.score - a.row.score);
  else kept.sort((a, b) => b.row.score - a.row.score || (b.row.posted_at?.getTime() ?? -Infinity) - (a.row.posted_at?.getTime() ?? -Infinity));
  return {
    matches: kept.slice(0, 300).map((x) => toMatch(x.row, currency)),
    total: rows.length,
    shown: kept.length,
    hidden,
    facets: {
      workMode: tally(except("workMode"), WORK_MODES, (f) => f.workMode),
      seniority: tally(except("seniority"), SENIORITIES, (f) => f.seniority),
      years: tally(except("years"), BUCKETS, (f) => yearsBucket(f.yearsAsked)),
      currency: currencies,
      salaryRange,
    },
  };
}

/** The most common salary currency among the rows, or null when none states a salary. */
export function topCurrency(rows: MatchRow[]): string | null {
  const n = new Map<string, number>();
  for (const r of rows) {
    const c = facetsOf(facetListing(r)).salary?.currency;
    if (c) n.set(c, (n.get(c) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
