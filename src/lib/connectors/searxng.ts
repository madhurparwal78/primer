import { config } from "../config";
import type { RawItem } from "../types";

interface SxResult { url: string; title: string; content?: string; publishedDate?: string | null }

export function parseSearxng(raw: { results?: SxResult[] }): RawItem[] {
  return (raw.results ?? []).map((r) => ({
    type: "article", url: r.url, title: r.title, text: (r.content ?? "").slice(0, 800), source: "searxng",
    publishedAt: r.publishedDate ?? undefined,
  }));
}

export async function fetchSearxng(q: string, limit = 10): Promise<RawItem[]> {
  const base = config.SEARXNG_URL;
  if (!base) return [];
  const res = await fetch(`${base.replace(/\/$/, "")}/search?${new URLSearchParams({ q, format: "json" })}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`SearXNG ${res.status}`);
  return parseSearxng(await res.json()).slice(0, limit);
}
