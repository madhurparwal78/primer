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

export type LessonImage = { url: string; width: number; height: number; alt: string; credit: string; license: string; sourceUrl: string };
export type LessonSource = { title: string; url: string; text: string; image: LessonImage | null };
type ImageInfo = {
  url?: string; thumburl?: string; thumbwidth?: number; thumbheight?: number; width?: number; height?: number; descriptionurl?: string;
  extmetadata?: Record<string, { value?: string } | undefined>;
};

const FREE_LICENSE = /^(cc0|cc[- ]by(?:-sa)?(?: \d(?:\.\d)?)?(?: \w+)?|public domain|pd(?:\b|-)|gfdl|attribution\b)/i;
const LOGO = /\b(logos?|icons?|wordmarks?|symbols?|emblems?|seals?|flags?|coat of arms|favicon|badges?|buttons?|screenshots?)\b/i;
const stripTags = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/**
 * A Wikimedia page image fit for a lesson, else null: freely licensed (not NonFree, a CC/PD/GFDL short name), not a
 * logo/icon/flag/screenshot by file name, at least 200x120 and not a sliver (aspect 0.4..3). Hotlinked thumb, credited. Pure.
 */
export function pickImage(file: string, info: ImageInfo | undefined, alt: string): LessonImage | null {
  const meta = info?.extmetadata ?? {};
  const license = stripTags(meta.LicenseShortName?.value ?? "");
  if (!info || meta.NonFree?.value === "true" || !FREE_LICENSE.test(license)) return null;
  if (LOGO.test(file.replace(/^file:/i, "").replace(/[_-]+/g, " "))) return null;
  const [w, h] = [info.width ?? 0, info.height ?? 0];
  if (w < 200 || h < 120 || w / h < 0.4 || w / h > 3) return null;
  const url = info.thumburl ?? info.url;
  if (!url?.startsWith("https://")) return null;
  return {
    url, width: info.thumbwidth ?? w, height: info.thumbheight ?? h, alt, license,
    credit: stripTags(meta.Artist?.value ?? "").slice(0, 80) || "Wikimedia Commons",
    sourceUrl: info.descriptionurl ?? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/^file:/i, ""))}`,
  };
}

async function wikiApi<T>(params: Record<string, string>): Promise<T> {
  const email = config.CONTACT_EMAIL;
  const res = await wikiFetch(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ ...params, format: "json", formatversion: "2", origin: "*" })}`, {
    headers: { "User-Agent": `primer/0.1 (self-hosted learning feed${email ? `; mailto:${email}` : ""})` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  return res.json() as Promise<T>;
}

/** The article's page image (pageimages), checked by pickImage; null when there is none or it doesn't pass. */
export async function pageImage(title: string): Promise<LessonImage | null> {
  type Pages<P> = { query?: { pages?: P[] } };
  const page = (await wikiApi<Pages<{ pageimage?: string }>>({ action: "query", titles: title, prop: "pageimages", piprop: "name" })).query?.pages?.[0];
  if (!page?.pageimage) return null;
  const file = (await wikiApi<Pages<{ imageinfo?: ImageInfo[] }>>({
    action: "query", titles: `File:${page.pageimage}`, prop: "imageinfo", iiprop: "url|size|extmetadata", iiurlwidth: "800",
    iiextmetadatafilter: "LicenseShortName|Artist|NonFree",
  })).query?.pages?.[0];
  return pickImage(page.pageimage, file?.imageinfo?.[0], title);
}

/**
 * Grounding for a topic's lesson: the first search hit that isn't a disambiguation page and that `fits` (the topic
 * gate), with its full text and page image.
 */
export async function wikiLessonSource(query: string, fits: (title: string, text: string) => boolean): Promise<LessonSource | null> {
  const page = (await fetchWikipedia(query, 3)).find((p) => !/\bmay (also )?refer to\b/i.test(p.text) && fits(p.title, p.text));
  if (!page) return null;
  const [text, image] = await Promise.all([fetchWikipediaText(page.title, 6000), pageImage(page.title).catch(() => null)]);
  return { title: page.title, url: page.url, text: text ?? page.text, image };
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
