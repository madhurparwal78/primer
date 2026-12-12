import type { JobFacets, YearsBucket } from "@/lib/types";
import { TITLE_JUNIOR, TITLE_SENIOR, yearsRequired } from "./search";

export type Salary = NonNullable<JobFacets["salary"]>;
export type FacetListing = { id: string; fetchedAt: Date; title: string; location: string | null; remote: boolean | null; salary: string | null; description: string };

// ---- salary ----
const ENTITIES: Record<string, string> = { mdash: "—", ndash: "–", nbsp: " ", amp: "&", euro: "€", pound: "£", dollar: "$", minus: "-", rsquo: "'", lsquo: "'", quot: '"' };
export const decodeEntities = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

const BANDS: Record<string, [number, number]> = {
  USD: [10_000, 2_000_000], EUR: [10_000, 2_000_000], GBP: [10_000, 2_000_000], CAD: [10_000, 2_000_000], AUD: [10_000, 2_000_000], SGD: [10_000, 2_000_000],
  INR: [100_000, 100_000_000],
};
const SYMBOLS: Record<string, string> = { "$": "USD", "us$": "USD", "ca$": "CAD", "c$": "CAD", "cad$": "CAD", "a$": "AUD", "au$": "AUD", "s$": "SGD", "sg$": "SGD",
  "£": "GBP", "€": "EUR", "₹": "INR", "rs": "INR", "rs.": "INR", "¥": "JPY" };
const CODES = "USD|INR|EUR|GBP|CAD|AUD|SGD|JPY";
// A currency marker: a code (optionally followed by $), or a symbol with an optional country prefix.
const CUR = `(?<![a-z])(?:(?:${CODES})\\s*\\$?|(?:US|CA|CAD|C|AU|A|SG|S)?\\$|[£€₹¥]|Rs\\.?)`;
// One amount: [currency] number [k | LPA | lakh | crore]; a number never starts inside a word or another number.
const AMOUNT = `(${CUR})?\\s*(?<![\\w.,])(\\d(?:[\\d,]*\\d)?(?:\\.\\d+)*)(?![\\d.,]*\\s*%)\\s*(k(?![a-z])|lpa\\b|lakhs?\\b|lacs?\\b|crores?\\b|cr\\b)?`;
const RANGE = new RegExp(`${AMOUNT}(?:\\s*(?:–|—|-|to)\\s*${AMOUNT})?(?:\\s*\\(?(${CODES})\\b)?`, "gi");
const UNIT = /^[^\d;]{0,25}?(\/\s*(?:hr|hour|h)\b|per hour|hourly|an hour|\/\s*(?:month|mo)\b|per month|monthly|a month|\/\s*(?:week|wk)\b|per week|weekly)/i;
const NOT_PAY_AFTER = /^\s*(?:[A-Z]{3}\s*)?(?:(?:signing|sign-on|joining|relocation|retention)\s+)?(?:bonus|equity|stipend)\b/i;
const NOT_PAY_BEFORE = /\b(bonus|stipend|allowance|reimburse\w*|benefits?|funding|raised|valuation|revenue)\b[^.\d]{0,20}$/i;

const num = (s: string) => {
  const n = s.replace(/,/g, "");
  return /^\d{1,3}(\.\d{3})+$/.test(n) ? Number(n.replace(/\./g, "")) : Number(n); // "€96.000" is European thousands
};
const MULT: [RegExp, number][] = [[/^k$/i, 1e3], [/^(lpa|lakhs?|lacs?)$/i, 1e5], [/^(crores?|cr)$/i, 1e7]];
const mult = (s: string | undefined) => (s && MULT.find(([re]) => re.test(s))?.[1]) || 1;

/** Every believable annual range in `text`, in order of appearance. */
export function salaryRanges(text: string): Salary[] {
  const out: Salary[] = [];
  for (const m of text.matchAll(RANGE)) {
    const [whole, cur1, n1, u1, cur2, n2, u2, code] = m;
    const at = m.index ?? 0;
    const after = text.slice(at + whole.length);
    if (NOT_PAY_AFTER.test(after) || NOT_PAY_BEFORE.test(text.slice(Math.max(0, at - 40), at))) continue;
    const indian = [u1, u2].some((u) => u && mult(u) >= 1e5);
    const sym = (c: string | undefined) => c && (SYMBOLS[c.replace(/\s+/g, "").toLowerCase()] ?? c.replace(/[\s$]+/g, "").toUpperCase());
    // A trailing code beats a bare "$" ("$120,000 — $165,000 CAD"); LPA/lakh/crore without a symbol is INR.
    const bare = (c: string | undefined) => !c || c.trim() === "$";
    const currency = (code && bare(cur1) && bare(cur2) ? code.toUpperCase() : sym(cur1) || sym(cur2) || code?.toUpperCase()) || (indian ? "INR" : null);
    if (!currency) continue;
    const m2 = mult(u2);
    const m1 = u1 ? mult(u1) : n2 && m2 > 1 && num(n1) < 1000 ? m2 : 1; // "₹45-65 LPA", "$100-120k"
    let min = num(n1) * m1;
    let max = n2 ? num(n2) * m2 : min;
    const unit = UNIT.exec(after)?.[1].toLowerCase() ?? "";
    const per = /h/.test(unit) && !/month|mo|week|wk/.test(unit) ? 2080 : /mo/.test(unit) ? 12 : /w/.test(unit) ? 52 : 1;
    min = Math.round(min * per);
    max = Math.round(max * per);
    const band = BANDS[currency];
    if (!band || !(min >= band[0] && max <= band[1]) || max < min || max > 5 * min) continue;
    out.push({ min, max, currency });
  }
  return out;
}

const PAY_WORD = /\b(?:salary|compensation|pay range|base pay|ctc|lpa|per annum|ote)\b/gi;
/** Ranges stated near a pay word in a description: 160 chars after it (and 40 before "LPA"/"per annum", which follow the number). */
export function descriptionSalaries(description: string): Salary[] {
  const text = decodeEntities(description);
  const out: Salary[] = [];
  const seen = new Set<number>();
  for (const m of text.matchAll(PAY_WORD)) {
    if (/^ote$/i.test(m[0]) && m[0] !== "OTE") continue;
    const at = m.index ?? 0;
    const start = /lpa|annum/i.test(m[0]) ? Math.max(0, at - 40) : at;
    const end = at + m[0].length + 160;
    if (seen.has(start)) continue;
    seen.add(start);
    for (const s of salaryRanges(text.slice(start, end))) if (!out.some((o) => o.min === s.min && o.max === s.max && o.currency === s.currency)) out.push(s);
  }
  return out;
}

/** All ranges a listing states: from the salary field, else from the description. */
export const listingSalaries = (l: Pick<FacetListing, "salary" | "description">): Salary[] => {
  const field = l.salary ? salaryRanges(decodeEntities(l.salary)) : [];
  return field.length ? field : descriptionSalaries(l.description);
};

// ---- work mode, seniority, job type ----
const HYBRID_DESC = /\bhybrid (?:role|position|work|working|schedule|model|setup)\b|\b(?:work|working) hybrid\b|\b\d days? (?:in|from) (?:the )?office\b/i;
export function workModeOf(l: Pick<FacetListing, "title" | "location" | "remote" | "description">): JobFacets["workMode"] {
  const head = `${l.title} ${l.location ?? ""}`;
  if (/\bhybrid\b/i.test(head) || HYBRID_DESC.test(l.description)) return "hybrid";
  if (l.remote === true || /\bremote\b/i.test(head)) return "remote";
  if (l.remote === false || /\b(on-?site|in[- ]office)\b/i.test(l.title)) return "onsite";
  return null;
}

// "lead" splits off the titles the scorer's TITLE_SENIOR already treats as senior.
const TITLE_LEAD = /\b(lead|head of|director|vp|engineering manager)\b/i;
const TITLE_MID = /\b(ii|iii|[23])\b/i;
export function seniorityOf(title: string, yearsAsked: number | null): JobFacets["seniority"] {
  if (TITLE_LEAD.test(title)) return "lead";
  if (TITLE_SENIOR.test(title)) return "senior";
  if (TITLE_JUNIOR.test(title.replace(/\bassociate\s+(director|manager)\b/gi, ""))) return "entry";
  if (TITLE_MID.test(title)) return "mid";
  if (yearsAsked == null) return null;
  return yearsAsked < 2 ? "entry" : yearsAsked < 5 ? "mid" : "senior";
}

const JOB_TYPES: [NonNullable<JobFacets["jobType"]>, RegExp][] = [
  ["internship", /\bintern(ship)?s?\b/i], ["contract", /\b(contract(or)?|freelance|contract[- ]to[- ]hire)\b/i],
  ["part_time", /\bpart[- ]?time\b/i], ["full_time", /\bfull[- ]?time\b/i],
];
export function jobTypeOf(title: string, description: string): JobFacets["jobType"] {
  for (const text of [title, description.slice(0, 600)]) {
    const hit = JOB_TYPES.find(([, re]) => re.test(text));
    if (hit) return hit[0];
  }
  return null;
}

export const yearsBucket = (y: number | null): YearsBucket | null => y == null ? null : y <= 2 ? "0-2" : y <= 5 ? "3-5" : "6+";

// ---- cache: facets are computed on read, never stored, so parser fixes apply to old rows ----
type Parsed = Omit<JobFacets, "salary"> & { salaries: Salary[] };
const CACHE_MAX = 5000;
const cache = new Map<string, Parsed>();
const keyOf = (l: Pick<FacetListing, "id" | "fetchedAt">) => `${l.id}:${l.fetchedAt.getTime()}`;
export const isCached = (l: Pick<FacetListing, "id" | "fetchedAt">) => cache.has(keyOf(l));

function parse(l: FacetListing): Parsed {
  const description = decodeEntities(l.description);
  const yearsAsked = yearsRequired(`${l.title}\n${description}`);
  return {
    salaries: listingSalaries(l),
    workMode: workModeOf({ ...l, description }),
    seniority: seniorityOf(l.title, yearsAsked),
    yearsAsked,
    jobType: jobTypeOf(l.title, description),
  };
}

/**
 * Facets of a listing (`description` must be the full text on a cache miss). With several salary ranges, the one in
 * `currency` wins, else the first. Cached by id + fetched_at, oldest evicted past 5,000.
 */
export function facetsOf(l: FacetListing, currency?: string): JobFacets {
  const key = keyOf(l);
  let p = cache.get(key);
  if (!p) {
    p = parse(l);
    cache.set(key, p);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  }
  const { salaries, ...rest } = p;
  return { ...rest, salary: salaries.find((s) => s.currency === currency) ?? salaries[0] ?? null };
}
