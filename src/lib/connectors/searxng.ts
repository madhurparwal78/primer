import { config } from "../config";
import type { RawItem } from "../types";

interface SxResult { url: string; title: string; content?: string; publishedDate?: string | null }

export function parseSearxng(raw: { results?: SxResult[] }): RawItem[] {
  return (raw.results ?? []).map((r) => ({
    type: "article", url: r.url, title: r.title, text: (r.content ?? "").slice(0, 800), source: "searxng",
    publishedAt: r.publishedDate ?? undefined,
  }));
}

/** Circuit breaker: when SEARXNG_URL is set but unreachable, log once and skip SearXNG for this long. */
export const SEARXNG_COOLDOWN_MS = 10 * 60_000;
let downUntil = 0;
export const resetSearxngBreaker = () => { downUntil = 0; };

export async function fetchSearxng(q: string, limit = 10): Promise<RawItem[]> {
  const base = config.SEARXNG_URL;
  if (!base || Date.now() < downUntil) return [];
  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/$/, "")}/search?${new URLSearchParams({ q, format: "json" })}`, { signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    // Unreachable (ECONNREFUSED, DNS, timeout): one warning, then skip quietly until the cooldown ends.
    downUntil = Date.now() + SEARXNG_COOLDOWN_MS;
    const err = e as Error & { cause?: { code?: string } };
    console.warn(`[searxng] ${base} unreachable (${err.cause?.code ?? err.message}); skipping SearXNG for 10 minutes`);
    return [];
  }
  if (!res.ok) throw new Error(`SearXNG ${res.status}`);
  return parseSearxng(await res.json()).slice(0, limit);
}
