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

export async function fetchYoutube(q: string, limit = 10): Promise<RawItem[]> {
  const key = config.YOUTUBE_API_KEY;
  if (!key) return [];
  const params = new URLSearchParams({
    part: "snippet", type: "video", maxResults: String(limit), q, videoEmbeddable: "true", safeSearch: "strict", key,
  });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`YouTube ${res.status}`);
  return parseYoutube(await res.json());
}
