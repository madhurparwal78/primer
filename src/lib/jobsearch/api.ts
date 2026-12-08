import { z } from "zod";
import { q } from "@/lib/db";
import { apiError } from "@/lib/http";
import type { SessionUser } from "@/lib/session";
import type { JobListing, JobMatch } from "@/lib/types";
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
  url: string; description: string; posted_at: Date | null; score: number; reasons: string[]; missing: string[]; status: JobMatch["status"]; application_id: string | null };
export const MATCH_SELECT = `SELECT l.id, l.source, l.title, l.company, l.location, l.remote, l.salary, l.url, l.description, l.posted_at,
  m.score, m.reasons, m.missing, m.status, m.application_id FROM job_matches m JOIN job_listings l ON l.id = m.listing_id`;
export const toMatch = (r: MatchRow): JobMatch => ({
  listing: { id: r.id, source: r.source, title: r.title, company: r.company, location: r.location, remote: r.remote, salary: r.salary,
    url: r.url, description: r.description, postedAt: r.posted_at?.toISOString() ?? null } satisfies JobListing,
  score: r.score, reasons: r.reasons, missing: r.missing, status: r.status, applicationId: r.application_id,
});
export const matchRows = (sql: string, params: unknown[]) => q<MatchRow>(sql, params);
