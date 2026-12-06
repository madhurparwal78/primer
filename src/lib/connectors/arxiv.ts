import { terms } from "../rag";
import { XMLParser } from "fast-xml-parser";
import { config } from "../config";
import type { RawItem } from "../types";

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
const arr = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const LICENSE = "arXiv metadata CC0";

function attribution(names: string[]) {
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
}

function paper(id: string, title: string, abstract: string, authors: string[], publishedAt?: string): RawItem {
  return {
    type: "paper", url: `https://arxiv.org/abs/${id}`, externalId: id, title, text: abstract.slice(0, 1500),
    source: "arxiv", publishedAt, license: LICENSE, attribution: attribution(authors),
  };
}

interface AtomEntry { id: string; title: string; summary: string; published?: string; author?: { name: string } | { name: string }[] }

export function parseArxiv(raw: string): RawItem[] {
  const entries = arr<AtomEntry>(xml.parse(raw)?.feed?.entry);
  return entries.map((e) => {
    const id = clean(e.id).replace(/^https?:\/\/arxiv\.org\/abs\//, "").replace(/v\d+$/, "");
    return paper(id, clean(e.title), clean(e.summary), arr(e.author).map((a) => clean(a.name)), e.published ? clean(e.published) : undefined);
  });
}

interface RssItem { title: string; link: string; description?: string; pubDate?: string; "dc:creator"?: string }

export function parseArxivRss(raw: string): RawItem[] {
  return arr<RssItem>(xml.parse(raw)?.rss?.channel?.item).map((it) => {
    const id = clean(it.link).replace(/^https?:\/\/arxiv\.org\/abs\//, "").replace(/v\d+$/, "");
    const abstract = clean(it.description).replace(/^arXiv:\S+\s+Announce Type:\s*\S+\s*/i, "").replace(/^Abstract:\s*/i, "");
    const date = it.pubDate ? new Date(clean(it.pubDate)) : undefined;
    return paper(id, clean(it.title), abstract, clean(it["dc:creator"]).split(/,\s*/).filter(Boolean), date && !isNaN(+date) ? date.toISOString() : undefined);
  });
}

// Serialize every arXiv request with >= gapMs between starts (arXiv asks for 1 req / 3 s).
let gapMs = 3000;
let chain: Promise<unknown> = Promise.resolve();
let lastStart = 0;
export const __setArxivGapMs = (ms: number) => { gapMs = ms; };

function limited(url: string): Promise<string> {
  const email = config.CONTACT_EMAIL;
  const headers = { "User-Agent": `primer/0.1${email ? ` (mailto:${email})` : ""}` };
  const run = chain.then(async () => {
    // loop: setTimeout may fire a ms early
    for (let wait; (wait = lastStart + gapMs - Date.now()) > 0; ) await new Promise((r) => setTimeout(r, wait));
    lastStart = Date.now();
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`arXiv ${res.status}`);
    return res.text();
  });
  chain = run.catch(() => undefined);
  return run;
}

/** arXiv's `all:a b` matches ANY word; AND the meaningful terms so results stay on-topic. */
export function arxivQuery(q: string): string {
  const words = [...terms(q)].slice(0, 4);
  return words.length ? words.map((w) => `all:${w}`).join(" AND ") : `all:${q}`;
}

/** fresh: newest submissions first instead of relevance. */
export async function fetchArxiv(q: string, limit = 10, opts?: { fresh?: boolean }): Promise<RawItem[]> {
  const sortBy = opts?.fresh ? "submittedDate" : "relevance";
  const params = new URLSearchParams({ search_query: arxivQuery(q), start: "0", max_results: String(limit), sortBy, sortOrder: "descending" });
  return parseArxiv(await limited(`https://export.arxiv.org/api/query?${params}`));
}

/** One paper's metadata (abstract) by arXiv id, through the same rate limiter. */
export async function fetchArxivById(id: string): Promise<RawItem | null> {
  const params = new URLSearchParams({ id_list: id, max_results: "1" });
  return parseArxiv(await limited(`https://export.arxiv.org/api/query?${params}`))[0] ?? null;
}

export async function fetchArxivNew(category: string): Promise<RawItem[]> {
  return parseArxivRss(await limited(`https://rss.arxiv.org/rss/${encodeURIComponent(category)}`));
}
