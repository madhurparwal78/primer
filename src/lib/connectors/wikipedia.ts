import { config } from "../config";
import type { RawItem } from "../types";

interface WikiPage { title: string; index?: number; extract?: string; fullurl?: string; missing?: boolean }

export function parseWikipedia(raw: { query?: { pages?: WikiPage[] } }): RawItem[] {
  return [...(raw.query?.pages ?? [])]
    .filter((p) => !p.missing && p.extract?.trim())
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) // search rank
    .map((p) => ({
      type: "article" as const,
      url: p.fullurl ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
      title: p.title,
      text: p.extract!.replace(/\s+/g, " ").trim().slice(0, 1500),
      source: "wikipedia",
      license: "CC BY-SA 4.0",
      attribution: "Wikipedia contributors",
    }));
}

// Wikimedia rate-limits bursts (research fans out many topics at once): one request at a time per process, GAP_MS apart.
const GAP_MS = 250;
let tail: Promise<unknown> = Promise.resolve();
let last = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry-After (seconds or HTTP date) → ms, capped at 10 s; 1 s when absent or unreadable. */
export function retryAfterMs(h: string | null, now = Date.now()): number {
  const s = Number(h);
  const ms = h && Number.isFinite(s) ? s * 1000 : h && !Number.isNaN(Date.parse(h)) ? Date.parse(h) - now : 1000;
  return Math.min(10_000, Math.max(0, ms));
}

/** Polite fetch: serialized with a GAP_MS gap; a 429 is retried up to 2 times after its Retry-After. */
export function wikiFetch(url: string, init: RequestInit, gapMs = GAP_MS): Promise<Response> {
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, last + gapMs - Date.now()));
      last = Date.now();
      const res = await fetch(url, init);
      if (res.status !== 429 || attempt >= 2) return res;
      await sleep(retryAfterMs(res.headers.get("retry-after")));
    }
  };
  const p = tail.then(run, run);
  tail = p.catch(() => {});
  return p;
}

/** One request: search + intro extracts + URLs (generator=search). Wikimedia policy wants a descriptive User-Agent. */
export async function fetchWikipedia(q: string, limit = 5): Promise<RawItem[]> {
  const params = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: q, gsrlimit: String(limit), prop: "extracts|info", exintro: "1",
    explaintext: "1", exlimit: "max", inprop: "url", format: "json", formatversion: "2", origin: "*",
  });
  const email = config.CONTACT_EMAIL;
  const res = await wikiFetch(`https://en.wikipedia.org/w/api.php?${params}`, {
    headers: { "User-Agent": `primer/0.1 (self-hosted learning feed${email ? `; mailto:${email}` : ""})` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  return parseWikipedia(await res.json());
}

/** Full plain-text article (all sections) for a deep dive; null when missing. */
export async function fetchWikipediaText(title: string, maxChars = 8000): Promise<string | null> {
  const params = new URLSearchParams({
    action: "query", prop: "extracts", explaintext: "1", titles: title, format: "json", formatversion: "2", origin: "*",
  });
  const email = config.CONTACT_EMAIL;
  const res = await wikiFetch(`https://en.wikipedia.org/w/api.php?${params}`, {
    headers: { "User-Agent": `primer/0.1 (self-hosted learning feed${email ? `; mailto:${email}` : ""})` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return null;
  const page = ((await res.json()) as { query?: { pages?: WikiPage[] } }).query?.pages?.[0];
  const text = page?.extract?.replace(/\n{3,}/g, "\n\n").trim();
  return text ? text.slice(0, maxChars) : null;
}
