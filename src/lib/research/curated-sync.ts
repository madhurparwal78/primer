import { cleanTitle, isBlockedUrl, stripEmoji } from "@/lib/rag";
import { q, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import { canonicalUrl } from "@/lib/url";
import { CURATED_SOURCES, fetchCurated } from "@/lib/connectors/curated";
import { fetch3b1bVideos } from "@/lib/connectors/threeb1b";
import { fetchFreeCodeCamp } from "@/lib/connectors/freecodecamp";
import type { RawItem } from "@/lib/types";

/** Pull curated GitHub lists into content_items. No LLM. `only`: just these repos / "freecodecamp" (and no 3b1b), e.g. newly added lists. */
export async function syncCurated(only?: string[]): Promise<number> {
  let added = 0;
  for (const src of CURATED_SOURCES.filter((s) => !only || only.includes(s.repo))) {
    let items;
    try {
      items = await fetchCurated(src);
    } catch (e) {
      console.warn(`[curated-sync] ${src.repo}/${src.path} failed:`, e);
      continue;
    }
    // Clean titles; links whose text is only a fragment ("· 2.") or from a blocked domain are skipped.
    items = items.flatMap((it) => {
      const title = cleanTitle(it.title);
      return title && !isBlockedUrl(it.url) ? [{ ...it, title }] : [];
    });
    added += await insertCurated(items);
  }
  if (!only || only.includes("freecodecamp")) added += await syncFreeCodeCamp();
  return added + (only ? 0 : await sync3b1b());
}

/** Insert new curated items (embedded in batches of 100); existing URLs are left alone. Returns how many were added. */
export async function insertCurated(items: RawItem[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < items.length; i += 100) {
    const batch = items.slice(i, i + 100);
    const vecs = await embed(batch.map((it) => `${it.title} ${it.text}`));
    const rows = await q(
      `INSERT INTO content_items (type, canonical_url, title, summary, source, topic, quality, curated, license, attribution, embedding)
       SELECT t.type, t.url, t.title, t.summary, t.source, t.topic, 0.75, true, t.license, t.attribution, t.emb::vector
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[])
              AS t(type, url, title, summary, source, topic, license, attribution, emb)
       ON CONFLICT (canonical_url) DO NOTHING RETURNING id`,
      [
        batch.map((it) => it.type),
        batch.map((it) => canonicalUrl(it.url)),
        batch.map((it) => stripEmoji(it.title)),
        batch.map((it) => stripEmoji(it.summary ?? it.text)),
        batch.map((it) => it.source),
        batch.map((it) => (it.topicHint ? stripEmoji(it.topicHint) : null)),
        batch.map((it) => it.license ?? null),
        batch.map((it) => it.attribution ?? null),
        vecs.map(toVec),
      ],
    );
    added += rows.length;
  }
  return added;
}

/** freeCodeCamp practice blocks (titles + links only). */
export async function syncFreeCodeCamp(): Promise<number> {
  try {
    return await insertCurated(await fetchFreeCodeCamp());
  } catch (e) {
    console.warn("[curated-sync] freecodecamp failed:", e);
    return 0;
  }
}

/**
 * 3Blue1Brown videos (official YouTube embeds). The transcript only shapes the embedding; the stored summary is our
 * own one-liner, so no unlicensed caption text is kept.
 */
export async function sync3b1b(): Promise<number> {
  let videos;
  try {
    const known = await q<{ canonical_url: string }>(`SELECT canonical_url FROM content_items WHERE source = 'youtube:3b1b'`);
    videos = await fetch3b1bVideos(new Set(known.map((r) => r.canonical_url)));
  } catch (e) {
    console.warn("[curated-sync] 3b1b failed:", e);
    return 0;
  }
  if (!videos.length) return 0;
  const vecs = await embed(videos.map((v) => `${v.title} ${v.text}`));
  const rows = await q(
    `INSERT INTO content_items (type, canonical_url, external_id, title, summary, source, topic, quality, curated, attribution, embedding)
     SELECT 'video', t.url, t.id, t.title, '3Blue1Brown animated explainer: ' || t.title, 'youtube:3b1b', t.topic, 0.9, true, '3Blue1Brown', t.emb::vector
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS t(url, id, title, topic, emb)
     ON CONFLICT (canonical_url) DO NOTHING RETURNING id`,
    [videos.map((v) => v.url), videos.map((v) => v.externalId!), videos.map((v) => stripEmoji(v.title)), videos.map((v) => (v.topicHint ? stripEmoji(v.topicHint) : null)), vecs.map(toVec)],
  );
  return rows.length;
}
