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

/** One request: search + intro extracts + URLs (generator=search). Wikimedia policy wants a descriptive User-Agent. */
export async function fetchWikipedia(q: string, limit = 5): Promise<RawItem[]> {
  const params = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: q, gsrlimit: String(limit), prop: "extracts|info", exintro: "1",
    explaintext: "1", exlimit: "max", inprop: "url", format: "json", formatversion: "2", origin: "*",
  });
  const email = config.CONTACT_EMAIL;
  const res = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, {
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
  const res = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, {
    headers: { "User-Agent": `primer/0.1 (self-hosted learning feed${email ? `; mailto:${email}` : ""})` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return null;
  const page = ((await res.json()) as { query?: { pages?: WikiPage[] } }).query?.pages?.[0];
  const text = page?.extract?.replace(/\n{3,}/g, "\n\n").trim();
  return text ? text.slice(0, maxChars) : null;
}
