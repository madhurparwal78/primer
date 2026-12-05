import type { RawItem } from "../types";

interface Hit { objectID: string; title: string | null; url: string | null; story_text?: string | null; created_at: string }

export function parseHn(raw: { hits: Hit[] }): RawItem[] {
  return raw.hits.filter((h) => h.title).map((h) => {
    const title = h.title ?? "";
    const story = (h.story_text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 800);
    return {
      type: "news", url: h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`, externalId: h.objectID,
      title, text: story ? `${title} ${story}` : title, source: "hn", publishedAt: h.created_at,
    };
  });
}

export async function fetchHn(q: string, limit = 10): Promise<RawItem[]> {
  const params = new URLSearchParams({ query: q, tags: "story", numericFilters: "points>20", hitsPerPage: String(limit) });
  const res = await fetch(`https://hn.algolia.com/api/v1/search?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HN ${res.status}`);
  return parseHn(await res.json());
}
