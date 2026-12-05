import { config } from "../config";
import type { RawItem } from "../types";

interface YtItem { id: { videoId?: string }; snippet: { title: string; description: string; channelTitle: string; publishedAt: string } }

export function parseYoutube(raw: { items?: YtItem[] }): RawItem[] {
  return (raw.items ?? []).flatMap((it) => {
    const id = it.id.videoId;
    if (!id) return [];
    const s = it.snippet;
    return [{
      type: "video" as const, url: `https://youtube.com/watch?v=${id}`, externalId: id, title: s.title,
      text: `${s.title} ${s.description}`.trim().slice(0, 800), source: "youtube", publishedAt: s.publishedAt, attribution: s.channelTitle,
    }];
  });
}

export async function fetchYoutube(q: string, limit = 10, channelId?: string): Promise<RawItem[]> {
  const key = config.YOUTUBE_API_KEY;
  if (!key) return [];
  const params = new URLSearchParams({
    part: "snippet", type: "video", maxResults: String(limit), q, videoEmbeddable: "true", safeSearch: "strict", key,
    ...(channelId ? { channelId } : {}),
  });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`YouTube ${res.status}`);
  return parseYoutube(await res.json());
}

/** Trusted explainer channels, in priority order. Each id verified from the channel page's "externalId" (2026-12). */
export const EXPLAINER_CHANNELS = [
  { name: "3Blue1Brown", id: "UCYO_jab_esuFRV4b17AJtAw" },
  { name: "Khan Academy", id: "UC4a-Gbdw7vOaccHmFo40b9g" },
  { name: "CrashCourse", id: "UCX6b17PVsYBQ0ip5gyeme-Q" },
  { name: "Veritasium", id: "UCHnyfMqiRRG1u-2MsSQLbXA" },
  { name: "Kurzgesagt", id: "UCsXVk37bltHxD1rDPwtNM8Q" },
] as const;

/**
 * Search the explainer channels in order and stop at the first whose hits mention the query (`relevant`), so a
 * topic usually costs one search (100 quota units). Hits are tagged source "youtube:explainer" (ranked higher).
 * Without YOUTUBE_API_KEY this is a no-op returning [].
 */
export async function fetchYoutubeExplainers(q: string, relevant: (it: RawItem) => boolean, limit = 3): Promise<RawItem[]> {
  if (!config.YOUTUBE_API_KEY) return [];
  for (const ch of EXPLAINER_CHANNELS) {
    const hits = (await fetchYoutube(q, limit, ch.id)).filter(relevant);
    if (hits.length) return hits.map((it) => ({ ...it, source: "youtube:explainer" }));
  }
  return [];
}
