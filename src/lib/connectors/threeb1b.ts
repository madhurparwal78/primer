import { config } from "../config";
import { canonicalUrl } from "../url";
import type { RawItem } from "../types";

// 3Blue1Brown's (deprecated, unlicensed) captions repo: <year>/<slug>/video_url.txt + english/transcript.txt.
// The transcript is only used transiently to embed/match the video to topics; it is never stored or shown.
const REPO = "3b1b/captions";
const RAW = `https://raw.githubusercontent.com/${REPO}/main`;

export function videoDirs(paths: string[]): string[] {
  return paths.filter((p) => /^\d{4}\/[^/]+\/video_url\.txt$/.test(p)).map((p) => p.replace(/\/video_url\.txt$/, ""));
}

export const humanizeSlug = (slug: string) => slug.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());

async function text(url: string, headers: Record<string, string> = {}): Promise<string | null> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  return res?.ok ? res.text() : null;
}

/** Videos not yet in `known` (canonical YouTube URLs). One GitHub API call, then raw files + YouTube oEmbed (no key). */
export async function fetch3b1bVideos(known: Set<string>): Promise<RawItem[]> {
  const auth: Record<string, string> = config.GITHUB_TOKEN ? { Authorization: `Bearer ${config.GITHUB_TOKEN}` } : {};
  const tree = await text(`https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`, auth);
  if (!tree) throw new Error("3b1b captions tree unavailable");
  const dirs = videoDirs((JSON.parse(tree) as { tree: { path: string }[] }).tree.map((t) => t.path));
  const out: RawItem[] = [];
  // ponytail: 6 at a time is polite for ~150 videos on a weekly job.
  for (let i = 0; i < dirs.length; i += 6) {
    const got = await Promise.all(dirs.slice(i, i + 6).map(async (dir): Promise<RawItem | null> => {
      const link = (await text(`${RAW}/${dir}/video_url.txt`))?.trim();
      if (!link) return null;
      const url = canonicalUrl(link);
      const id = new URL(url).searchParams.get("v");
      if (!id || known.has(url)) return null;
      const [transcript, oembed] = await Promise.all([
        text(`${RAW}/${dir}/english/transcript.txt`),
        text(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`),
      ]);
      const slug = dir.split("/")[1];
      const title = (oembed && (JSON.parse(oembed) as { title?: string }).title) || humanizeSlug(slug);
      return {
        type: "video", url, externalId: id, title, source: "youtube:3b1b", curated: true, attribution: "3Blue1Brown",
        topicHint: humanizeSlug(slug), text: (transcript ?? "").replace(/\s+/g, " ").slice(0, 2000),
      };
    }));
    out.push(...got.filter((x): x is RawItem => x !== null));
  }
  return out;
}
