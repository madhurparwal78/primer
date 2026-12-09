import { cached } from "@/lib/cache";
import { config } from "@/lib/config";
import type { JobListing, JobSearch, JobSourceInfo } from "@/lib/types";

/**
 * Job sources. Each has a pure `parse*` (fixture-tested) and a fetch that only ever GETs public job data (the jobspy
 * sidecar is the one POST, to our own container). Nothing here, or anywhere, submits an application.
 */
export type ListingIn = Omit<JobListing, "id"> & { externalId: string };
export type Company = JobSearch["companies"][number];
export type SearchInput = Pick<JobSearch, "query" | "location" | "remote" | "companies">;

const UA = "Primer/0.1 (self-hosted personal job search)";
const CACHE_DAYS = 0.25; // ~6 h: Remotive asks for at most 4 fetches a day

// ---- text helpers ----
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });

/** HTML (or entity-escaped HTML, as Greenhouse/Arbeitnow send it) → plain text with line breaks, <= max chars. */
export function cleanText(html: string | null | undefined, max = 8000): string {
  let s = html ?? "";
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/li|\/h\d|\/div|\/ul)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/<[a-z/!][^>]*$/i, " "); // a tag cut off by truncation
  return decodeEntities(s).replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

const iso = (v: unknown): string | null => {
  if (v == null || v === "") return null;
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v)
    : new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(String(v)) ? `${v}Z` : String(v)); // Remotive: UTC without a zone
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const tagsLine = (tags: unknown) => (Array.isArray(tags) && tags.length ? `\nTags: ${tags.join(", ")}` : "");
const money = (min?: number | null, max?: number | null, unit = "$") =>
  min && min > 0 ? `${unit}${min.toLocaleString("en-US")}${max && max > min ? `–${unit}${max.toLocaleString("en-US")}` : ""}` : null;
const titleCase = (slug: string) => slug.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// ---- polite fetch: one request per host per second, 20 s timeout, identifying UA, GET by default ----
const hostQueue = new Map<string, Promise<void>>();
const GAP_MS = 1000;
export async function politeJson<T>(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
  const host = new URL(url).host;
  const prev = hostQueue.get(host) ?? Promise.resolve();
  hostQueue.set(host, prev.then(() => new Promise((r) => setTimeout(r, GAP_MS))));
  await prev;
  const res = await fetch(url, { ...init, headers: { "user-agent": UA, accept: "application/json", ...init.headers }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${host} answered ${res.status}`);
  return (await res.json()) as T;
}

// ---- Remotive (https://remotive.com/api-documentation): link back + name Remotive; max ~4 fetches/day ----
type RemotiveJob = { id: number; url: string; title: string; company_name: string; tags?: string[]; publication_date?: string; candidate_required_location?: string; salary?: string; description?: string };
export const parseRemotive = (raw: { jobs?: RemotiveJob[] }): ListingIn[] => (raw.jobs ?? []).map((j) => ({
  source: "remotive", externalId: String(j.id), title: j.title.trim(), company: j.company_name.trim(),
  location: j.candidate_required_location || null, remote: true, salary: j.salary?.trim() || null, url: j.url,
  description: cleanText((j.description ?? "") + tagsLine(j.tags)), postedAt: iso(j.publication_date),
}));

// ---- Remote OK (https://remoteok.com/api): element 0 is the legal notice; link back + name Remote OK ----
type RemoteOkJob = { id?: string; position?: string; company?: string; location?: string; tags?: string[]; description?: string; url?: string; date?: string; salary_min?: number; salary_max?: number };
export const parseRemoteOk = (raw: RemoteOkJob[]): ListingIn[] => raw.filter((j) => j.id && j.position && j.url).map((j) => ({
  source: "remoteok", externalId: String(j.id), title: j.position!.trim(), company: (j.company ?? "").trim() || "Unknown",
  location: j.location?.trim() || null, remote: true, salary: money(j.salary_min, j.salary_max), url: j.url!,
  description: cleanText((j.description ?? "") + tagsLine(j.tags)), postedAt: iso(j.date),
}));

// ---- Arbeitnow (https://www.arbeitnow.com/api/job-board-api): newest 300, mostly Germany/EU, no query param ----
type ArbeitnowJob = { slug: string; company_name: string; title: string; description?: string; remote?: boolean; url: string; tags?: string[]; location?: string; created_at?: number };
export const parseArbeitnow = (raw: { data?: ArbeitnowJob[] }): ListingIn[] => (raw.data ?? []).map((j) => ({
  source: "arbeitnow", externalId: j.slug, title: j.title.trim(), company: j.company_name.trim(), location: j.location?.trim() || null,
  remote: typeof j.remote === "boolean" ? j.remote : null, salary: null, url: j.url,
  description: cleanText((j.description ?? "") + tagsLine(j.tags)), postedAt: iso(j.created_at),
}));

// ---- HN "Ask HN: Who is hiring?" via Algolia: top-level comments, first line "Company | Role | Location | …" ----
type HnHit = { objectID: string; comment_text?: string | null; created_at?: string; parent_id?: number | string; story_id?: number | string };
const ROLE = /engineer|developer|designer|scientist|manager|\blead\b|architect|analyst|devops|\bsre\b|head of|director|founding|intern|specialist|researcher|product|marketer|writer|recruiter|accountant|executive|programmer|\bcto\b|\bvp\b|consultant|administrator|technician/i;
const LOC = /remote|onsite|on-site|in-office|hybrid|[A-Z][a-z]+,\s*[A-Z]|\b(usa|us|uk|eu|europe|canada|india|germany|nyc|sf|london|berlin|new york|san francisco|bay area|worldwide|anywhere)\b/i;
const JUNK = /^(full[- ]?time|part[- ]?time|contract|freelance|intern(ship)?s?|visa|equity|https?:\/\/\S+)$/i;
export function parseHnComment(h: HnHit): ListingIn | null {
  const html = h.comment_text ?? "";
  const first = cleanText(html.split(/<p>/i)[0], 600).replace(/\n/g, " ");
  const parts = first.split("|").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const rest = parts.slice(1).filter((p) => !JUNK.test(p));
  const role = rest.find((p) => ROLE.test(p) && !/https?:\/\//.test(p)) ?? rest.find((p) => !LOC.test(p) && !/https?:\/\//.test(p));
  if (!role) return null;
  const location = rest.find((p) => p !== role && LOC.test(p) && !/https?:\/\//.test(p)) ?? null;
  const salary = parts.find((p) => /[$€£₹]\s?\d|\d+\s?k\b/i.test(p) && p !== role) ?? null;
  return {
    source: "hn", externalId: h.objectID, title: role.slice(0, 160), company: parts[0].replace(/\s*\(https?:[^)]*\)/, "").slice(0, 160),
    location: location?.slice(0, 160) ?? null, remote: /\bremote\b/i.test(first) ? true : /\b(onsite|on-site|in-office)\b/i.test(first) ? false : null,
    salary: salary?.slice(0, 80) ?? null, url: `https://news.ycombinator.com/item?id=${h.objectID}`, description: cleanText(html), postedAt: iso(h.created_at),
  };
}
export const parseHn = (raw: { hits?: HnHit[] }, storyId: string): ListingIn[] =>
  (raw.hits ?? []).filter((h) => String(h.parent_id) === storyId).map(parseHnComment).filter((l): l is ListingIn => !!l);

async function fetchHnHiring(): Promise<ListingIn[]> {
  const threads = await politeJson<{ hits: { objectID: string; title: string }[] }>(
    "https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5");
  const story = threads.hits.find((h) => /^Ask HN: Who is hiring\?/i.test(h.title));
  if (!story) return [];
  return parseHn(await politeJson(`https://hn.algolia.com/api/v1/search?tags=comment,story_${story.objectID}&hitsPerPage=1000`), story.objectID);
}

// ---- Adzuna (https://developer.adzuna.com/docs/search): needs app id/key; country from the location ----
const COUNTRIES: [RegExp, string][] = [
  [/india|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|chennai|kolkata|noida|gurgaon|gurugram|ahmedabad/i, "in"],
  [/\buk\b|united kingdom|england|scotland|wales|london|manchester|edinburgh/i, "gb"],
  [/germany|deutschland|berlin|munich|münchen|hamburg|frankfurt/i, "de"], [/france|paris|lyon/i, "fr"],
  [/netherlands|amsterdam|rotterdam/i, "nl"], [/canada|toronto|vancouver|montreal/i, "ca"], [/australia|sydney|melbourne/i, "au"],
  [/singapore/i, "sg"], [/spain|madrid|barcelona/i, "es"], [/italy|milan|rome/i, "it"], [/poland|warsaw|krakow/i, "pl"],
  [/brazil|são paulo|sao paulo/i, "br"], [/mexico/i, "mx"], [/new zealand|auckland/i, "nz"], [/south africa|cape town|johannesburg/i, "za"],
  [/austria|vienna/i, "at"], [/switzerland|zurich|geneva/i, "ch"], [/belgium|brussels/i, "be"],
];
export const adzunaCountry = (location: string | null) => COUNTRIES.find(([re]) => re.test(location ?? ""))?.[1] ?? "us";
const COUNTRY_ONLY = /^(india|uk|united kingdom|usa|us|united states|germany|france|netherlands|canada|australia|singapore|spain|italy|poland|brazil|mexico|new zealand|south africa|austria|switzerland|belgium)$/i;
type AdzunaJob = { id: string | number; title: string; description?: string; created?: string; redirect_url: string; company?: { display_name?: string }; location?: { display_name?: string }; salary_min?: number; salary_max?: number };
export const parseAdzuna = (raw: { results?: AdzunaJob[] }, country = "us"): ListingIn[] => (raw.results ?? []).map((j) => {
  const description = cleanText(j.description);
  const title = cleanText(j.title, 300);
  return {
    source: "adzuna", externalId: `${country}:${j.id}`, title, company: j.company?.display_name?.trim() || "Unknown",
    location: j.location?.display_name?.trim() || null, remote: /\bremote\b/i.test(`${title} ${description}`) ? true : null,
    salary: money(Math.round(j.salary_min ?? 0), Math.round(j.salary_max ?? 0), country === "in" ? "₹" : country === "gb" ? "£" : ["de", "fr", "nl", "es", "it", "at", "be"].includes(country) ? "€" : "$"),
    url: j.redirect_url, description, postedAt: iso(j.created),
  };
});
async function fetchAdzuna(s: SearchInput): Promise<ListingIn[]> {
  const country = adzunaCountry(s.location);
  const params = new URLSearchParams({
    app_id: config.ADZUNA_APP_ID!, app_key: config.ADZUNA_APP_KEY!, results_per_page: "50", max_days_old: "30",
    what: s.remote ? `${s.query} remote` : s.query, "content-type": "application/json",
  });
  if (s.location && !COUNTRY_ONLY.test(s.location.trim())) params.set("where", s.location.split(",")[0].trim());
  return parseAdzuna(await politeJson(`https://api.adzuna.com/v1/api/jobs/${country}/search/1?${params}`), country);
}

// ---- company ATS boards (public, documented posting APIs) ----
type GhJob = { id: number; title: string; absolute_url: string; company_name?: string; location?: { name?: string }; content?: string; first_published?: string; updated_at?: string };
export const parseGreenhouse = (raw: { jobs?: GhJob[] }, slug: string): ListingIn[] => (raw.jobs ?? []).map((j) => ({
  source: "greenhouse", externalId: `${slug}:${j.id}`, title: j.title.trim(), company: j.company_name?.trim() || titleCase(slug),
  location: j.location?.name?.trim() || null, remote: /remote/i.test(j.location?.name ?? "") ? true : null, salary: null,
  url: j.absolute_url, description: cleanText(j.content), postedAt: iso(j.first_published ?? j.updated_at),
}));
type LeverJob = { id: string; text: string; hostedUrl: string; createdAt?: number; workplaceType?: string; categories?: { location?: string };
  descriptionPlain?: string; additionalPlain?: string; lists?: { text: string; content: string }[]; salaryRange?: { min?: number; max?: number; currency?: string; interval?: string } };
export const parseLever = (raw: LeverJob[], slug: string): ListingIn[] => (Array.isArray(raw) ? raw : []).map((j) => ({
  source: "lever", externalId: j.id, title: j.text.trim(), company: titleCase(slug), location: j.categories?.location?.trim() || null,
  remote: j.workplaceType === "remote" ? true : j.workplaceType === "onsite" || j.workplaceType === "hybrid" ? false : null,
  salary: j.salaryRange?.min ? `${j.salaryRange.currency ?? ""} ${money(j.salaryRange.min, j.salaryRange.max, "")}${j.salaryRange.interval ? ` ${j.salaryRange.interval}` : ""}`.trim() : null,
  url: j.hostedUrl, postedAt: iso(j.createdAt),
  description: cleanText([j.descriptionPlain ?? "", ...(j.lists ?? []).map((l) => `${l.text}\n${cleanText(l.content)}`), j.additionalPlain ?? ""].join("\n\n")),
}));
type AshbyJob = { id: string; title: string; location?: string; isRemote?: boolean; isListed?: boolean; jobUrl: string; descriptionPlain?: string; descriptionHtml?: string; publishedAt?: string; compensation?: { compensationTierSummary?: string | null } };
export const parseAshby = (raw: { jobs?: AshbyJob[] }, slug: string): ListingIn[] => (raw.jobs ?? []).filter((j) => j.isListed !== false).map((j) => ({
  source: "ashby", externalId: j.id, title: j.title.trim(), company: titleCase(slug), location: j.location?.trim() || null,
  remote: typeof j.isRemote === "boolean" ? j.isRemote : null, salary: j.compensation?.compensationTierSummary ?? null,
  url: j.jobUrl, description: cleanText(j.descriptionPlain || j.descriptionHtml), postedAt: iso(j.publishedAt),
}));
const ATS = {
  greenhouse: (slug: string) => politeJson<{ jobs?: GhJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`).then((r) => parseGreenhouse(r, slug)),
  lever: (slug: string) => politeJson<LeverJob[]>(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`).then((r) => parseLever(r, slug)),
  ashby: (slug: string) => politeJson<{ jobs?: AshbyJob[] }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`).then((r) => parseAshby(r, slug)),
};
async function fetchAts(ats: keyof typeof ATS, s: SearchInput): Promise<ListingIn[]> {
  const out: ListingIn[] = [];
  for (const c of s.companies.filter((c) => c.ats === ats).slice(0, 40)) { // up to 20 of the user's + the India defaults
    try {
      out.push(...(await cached<ListingIn>(`job:${ats}`, c.slug, () => ATS[ats](c.slug), CACHE_DAYS)));
    } catch (e) {
      console.warn(`[jobs] ${ats}/${c.slug}:`, e instanceof Error ? e.message : e); // one bad slug doesn't sink the others
    }
  }
  return out;
}

// ---- Himalayas (https://himalayas.app/api): free search API; Apply must use applicationLink, credit Himalayas with a link ----
type HimalayasJob = { title: string; companyName: string; guid: string; applicationLink?: string; locationRestrictions?: string[]; description?: string; excerpt?: string;
  pubDate?: number; minSalary?: number | null; maxSalary?: number | null; currency?: string | null; seniority?: string[]; categories?: string[] };
export const parseHimalayas = (raw: { jobs?: HimalayasJob[] }): ListingIn[] => (raw.jobs ?? []).filter((j) => j.title && j.guid).map((j) => ({
  source: "himalayas", externalId: j.guid, title: j.title.trim(), company: j.companyName?.trim() || "Unknown",
  location: j.locationRestrictions?.length ? j.locationRestrictions.join(", ") : "Worldwide", remote: true,
  salary: money(j.minSalary, j.maxSalary, j.currency ? `${j.currency} ` : "$"), url: j.applicationLink || j.guid,
  description: cleanText((j.description || j.excerpt || "") + tagsLine([...(j.seniority ?? []), ...(j.categories ?? [])].map((c) => c.replace(/-/g, " ")))), postedAt: iso(j.pubDate),
}));
/** Query search, 3 pages of 20; country from the location, else India for India-region users. */
async function fetchHimalayas(s: SearchInput, region: string | null): Promise<ListingIn[]> {
  const country = s.location && !s.remote ? adzunaCountry(s.location) : region === "india" ? "in" : null;
  const out: ListingIn[] = [];
  for (const page of [1, 2, 3]) {
    const params = new URLSearchParams({ q: s.query, page: String(page) });
    if (country && (s.location || region === "india")) params.set("country", country);
    const r = await politeJson<{ jobs?: HimalayasJob[] }>(`https://himalayas.app/jobs/api/search?${params}`);
    out.push(...parseHimalayas(r));
    if ((r.jobs ?? []).length < 20) break;
  }
  return out;
}

// ---- Jobicy (https://jobi.cy/apidocs): credit Jobicy with a direct link; apply buttons go to the job's own URL ----
type JobicyJob = { id: number | string; url: string; jobTitle: string; companyName?: string; jobGeo?: string; jobLevel?: string; jobIndustry?: string[];
  jobDescription?: string; jobExcerpt?: string; pubDate?: string; salaryMin?: number; salaryMax?: number; salaryCurrency?: string };
export const parseJobicy = (raw: { jobs?: JobicyJob[] }): ListingIn[] => (raw.jobs ?? []).filter((j) => j.jobTitle && j.url).map((j) => ({
  source: "jobicy", externalId: String(j.id), title: decodeEntities(j.jobTitle.trim()), company: decodeEntities(j.companyName?.trim() || "Unknown"),
  location: j.jobGeo?.replace(/\s*,\s*/g, ", ").trim() || "Anywhere", remote: true,
  salary: money(j.salaryMin, j.salaryMax, j.salaryCurrency ? `${j.salaryCurrency} ` : "$"), url: j.url,
  description: cleanText((j.jobDescription || j.jobExcerpt || "") + tagsLine([j.jobLevel, ...(j.jobIndustry ?? [])].filter(Boolean))), postedAt: iso(j.pubDate),
}));
/** Newest 100 (whole feed) plus, for India-region users, the India-eligible ones. */
async function fetchJobicy(region: string | null): Promise<ListingIn[]> {
  const urls = ["https://jobicy.com/api/jobs?count=100", ...(region === "india" ? ["https://jobicy.com/api/jobs?count=100&geo=india"] : [])];
  const out: ListingIn[] = [];
  for (const u of urls) out.push(...parseJobicy(await politeJson(u)));
  return out;
}

/**
 * Public ATS boards of companies hiring tech roles in India (each checked live in Dec 2026 to list India jobs). Searched
 * automatically for India-region users, after the boards they added themselves.
 */
export const INDIA_COMPANIES: Company[] = [
  ..."groww inmobi rubrik databricks observeai sigmoid highradius hackerrank zscaler okta mongodb gitlab elastic netskope twilio stripe agoda airbnb"
    .split(" ").map((slug) => ({ ats: "greenhouse" as const, slug })),
  ..."meesho cred zeta mindtickle fampay paytm acceldata hevodata nium".split(" ").map((slug) => ({ ats: "lever" as const, slug })),
  ..."atlan sarvam tekion snowflake spotdraft headout".split(" ").map((slug) => ({ ats: "ashby" as const, slug })),
];

// ---- JobSpy sidecar (opt-in, owner-only): LinkedIn / Indeed / Glassdoor scraping, low volume ----
type SpyJob = { id?: string; site: string; url: string; title: string; company?: string | null; location?: string | null; is_remote?: boolean | null; salary?: string | null; description?: string | null; date_posted?: string | null };
export const parseJobSpy = (raw: { jobs?: SpyJob[] }): ListingIn[] => (raw.jobs ?? []).filter((j) => j.url && j.title).map((j) => ({
  source: j.site, externalId: j.id || j.url, title: j.title.trim(), company: j.company?.trim() || "Unknown", location: j.location?.trim() || null,
  remote: j.is_remote ?? null, salary: j.salary || null, url: j.url, description: cleanText(j.description), postedAt: iso(j.date_posted),
}));
const fetchJobSpy = async (s: SearchInput) => parseJobSpy(await politeJson(`${config.JOBSPY_URL!.replace(/\/$/, "")}/search`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ sites: ["linkedin", "indeed", "glassdoor"], query: s.query, location: s.location ?? (s.remote ? "Remote" : null), results: 20, hours_old: 72 }),
}, 180_000));

// ---- registry ----
/** region: the user's region ("india" | "global"), used by sources that can filter by country. */
type Source = Omit<JobSourceInfo, "enabled"> & { available: () => boolean; fetch: (s: SearchInput, region: string | null) => Promise<ListingIn[]> };
const key = (s: SearchInput) => `${s.query.toLowerCase()}|${(s.location ?? "").toLowerCase()}|${s.remote}`;
/** Feed-style APIs have no useful query param: cache the whole feed once, filter per search (filterListings). */
const feed = (id: string, url: string, parse: (raw: never) => ListingIn[]) => () => cached<ListingIn>(`job:${id}`, "all", async () => parse(await politeJson(url)), CACHE_DAYS);

// Company boards first: they're the employer's own posting, so dedupe keeps them over aggregator copies.
export const SOURCES: Source[] = [
  { id: "greenhouse", label: "Greenhouse boards", kind: "ats", needsKey: false, ownerOnly: false, available: () => true,
    note: "Company boards you add (boards-api.greenhouse.io).", fetch: (s) => fetchAts("greenhouse", s) },
  { id: "lever", label: "Lever boards", kind: "ats", needsKey: false, ownerOnly: false, available: () => true,
    note: "Company boards you add (api.lever.co).", fetch: (s) => fetchAts("lever", s) },
  { id: "ashby", label: "Ashby boards", kind: "ats", needsKey: false, ownerOnly: false, available: () => true,
    note: "Company boards you add (api.ashbyhq.com).", fetch: (s) => fetchAts("ashby", s) },
  { id: "remotive", label: "Remotive", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "Remote jobs. The public API lists only its ~15 newest jobs, 24 h delayed. Listings link back to Remotive.",
    fetch: feed("remotive", "https://remotive.com/api/remote-jobs", parseRemotive) },
  { id: "remoteok", label: "Remote OK", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "Remote jobs, ~100 newest. Remote OK requires showing it as the source and linking back.",
    fetch: feed("remoteok", "https://remoteok.com/api", parseRemoteOk) },
  { id: "arbeitnow", label: "Arbeitnow", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "300 newest jobs, mostly Germany/Europe.", fetch: feed("arbeitnow", "https://www.arbeitnow.com/api/job-board-api", parseArbeitnow) },
  { id: "hn", label: "HN Who is hiring", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "This month's Ask HN: Who is hiring? thread (company, role and location read from each post's first line).",
    fetch: () => cached<ListingIn>("job:hn", "latest", fetchHnHiring, CACHE_DAYS) },
  { id: "himalayas", label: "Himalayas", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "Remote jobs searched by your query, including India-eligible roles. Listings link back to Himalayas; apply through its link.",
    fetch: (s, region) => cached<ListingIn>("job:himalayas", `${key(s)}|${region ?? ""}`, () => fetchHimalayas(s, region), CACHE_DAYS) },
  { id: "jobicy", label: "Jobicy", kind: "api", needsKey: false, ownerOnly: false, available: () => true,
    note: "Remote jobs: the 100 newest, plus India-eligible ones for India-region users. Jobicy is credited with a link on each listing.",
    fetch: (_s, region) => cached<ListingIn>("job:jobicy", region ?? "", () => fetchJobicy(region), CACHE_DAYS) },
  { id: "adzuna", label: "Adzuna", kind: "api", needsKey: true, ownerOnly: false, available: () => !!(config.ADZUNA_APP_ID && config.ADZUNA_APP_KEY),
    note: "Large aggregator (US, UK, India and 16 more countries, picked from the location). Needs ADZUNA_APP_ID/ADZUNA_APP_KEY. Descriptions are short snippets.",
    fetch: (s) => cached<ListingIn>("job:adzuna", key(s), () => fetchAdzuna(s), CACHE_DAYS) },
  { id: "jobspy", label: "LinkedIn / Indeed / Glassdoor", kind: "scraper", needsKey: false, ownerOnly: true,
    available: () => !!(config.ENABLE_JOBSPY && config.JOBSPY_URL),
    note: "Off by default, owner only. Scrapes sites whose terms forbid it; your IP can be blocked. Needs ENABLE_JOBSPY=true and the 'jobs' docker profile.",
    fetch: (s) => cached<ListingIn>("job:jobspy", key(s), () => fetchJobSpy(s), CACHE_DAYS) },
];
export const DEFAULT_SOURCES = SOURCES.filter((s) => s.kind !== "scraper").map((s) => s.id);
/** Usable by this user right now: configured, and owner-only sources only for the owner. */
export const usable = (s: Source, isOwner: boolean) => s.available() && (!s.ownerOnly || isOwner);
export const sourceList = (isOwner: boolean): JobSourceInfo[] =>
  SOURCES.map(({ available: _a, fetch: _f, ...s }) => ({ ...s, enabled: usable({ ...s, available: _a, fetch: _f }, isOwner) }));
