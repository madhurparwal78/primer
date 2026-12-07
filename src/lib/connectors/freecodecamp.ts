import type { RawItem } from "../types";

// freeCodeCamp's English curriculum (BSD-3-Clause) as PRACTICE resources, one per block (workshop / lab / legacy
// challenge set). Stored: titles, superblock > block path and a link to the block's first challenge on
// freecodecamp.org. No challenge text.
// Structure + titles come from the repo (curriculum/structure/curriculum.json, client/i18n/locales/english/intro.json);
// block pages don't exist on the site (/learn/<sb>/<block>/ is a 404), so each block links to its first challenge,
// whose slug is in the site's per-superblock Gatsby page-data (checked live 2026-12).
const RAW = "https://raw.githubusercontent.com/freeCodeCamp/freeCodeCamp/main";
const SITE = "https://www.freecodecamp.org";
const UA = { "User-Agent": "primer/0.1 (self-hosted learning feed)" };
/** Spoken-language courses and the sandbox aren't coding practice. */
const SKIP_SUPERBLOCK = /english-for-developers|professional-(spanish|chinese)|dev-playground/;
/** Lectures, reviews, quizzes and exams aren't hands-on; legacy blocks have no label and are challenge sets. */
const PRACTICE_LABELS = new Set(["workshop", "lab", null, undefined]);

type Intro = Record<string, { title?: string; blocks?: Record<string, { title?: string }> }>;
type Node = { challenge: { block: string; blockLabel?: string | null; fields: { slug: string } } };
export type PageData = { result: { data: { allChallengeNode: { nodes: Node[] } } } };

/** One superblock's page-data → one practice item per block (first challenge's URL), skipping blocks in `seen`. */
export function parseFccSuperblock(superblock: string, page: PageData, intro: Intro, seen = new Set<string>()): RawItem[] {
  const sb = intro[superblock];
  const first = new Map<string, Node["challenge"]>();
  for (const { challenge: c } of page.result.data.allChallengeNode.nodes) if (!first.has(c.block)) first.set(c.block, c);
  const out: RawItem[] = [];
  for (const [block, c] of first) {
    const title = sb?.blocks?.[block]?.title?.trim();
    if (!title || !PRACTICE_LABELS.has(c.blockLabel) || seen.has(block)) continue;
    seen.add(block);
    const topicHint = `${sb!.title ?? superblock} > ${title}`;
    out.push({
      type: "practice", url: `${SITE}${c.fields.slug}`, title, curated: true, topicHint, source: "freecodecamp",
      license: "BSD-3-Clause", attribution: "freeCodeCamp", text: `${topicHint}: hands-on ${c.blockLabel ?? "practice"} on freeCodeCamp`,
    });
  }
  return out;
}

/** v9 certifications first, so a block shared with a legacy/sub superblock links into the current curriculum. */
export const orderSuperblocks = (list: string[]) =>
  [...list.filter((s) => s.endsWith("-v9")), ...list.filter((s) => !s.endsWith("-v9"))].filter((s) => !SKIP_SUPERBLOCK.test(s));

export async function fetchFreeCodeCamp(): Promise<RawItem[]> {
  const get = async <T>(url: string): Promise<T> => {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`freeCodeCamp ${res.status} ${url}`);
    return res.json() as Promise<T>;
  };
  const [{ superblocks }, intro] = await Promise.all([
    get<{ superblocks: string[] }>(`${RAW}/curriculum/structure/curriculum.json`),
    get<Intro>(`${RAW}/client/i18n/locales/english/intro.json`),
  ]);
  const seen = new Set<string>();
  const out: RawItem[] = [];
  for (const sb of orderSuperblocks(superblocks)) {
    try {
      out.push(...parseFccSuperblock(sb, await get<PageData>(`${SITE}/page-data/learn/${sb}/page-data.json`), intro, seen));
    } catch (e) {
      console.warn(`[freecodecamp] ${sb} skipped:`, e instanceof Error ? e.message : e); // superblocks without a site page (404)
    }
  }
  return out;
}
