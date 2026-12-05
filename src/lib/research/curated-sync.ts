import { q, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import { canonicalUrl } from "@/lib/url";
import { CURATED_SOURCES, fetchCurated } from "@/lib/connectors/curated";

/** Pull curated GitHub lists into content_items. No LLM. */
export async function syncCurated(): Promise<number> {
  let added = 0;
  for (const src of CURATED_SOURCES) {
    let items;
    try {
      items = await fetchCurated(src);
    } catch (e) {
      console.warn(`[curated-sync] ${src.repo}/${src.path} failed:`, e);
      continue;
    }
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
          batch.map((it) => it.title),
          batch.map((it) => it.text),
          batch.map((it) => it.source),
          batch.map((it) => it.topicHint ?? null),
          batch.map((it) => it.license ?? null),
          batch.map((it) => it.attribution ?? null),
          vecs.map(toVec),
        ],
      );
      added += rows.length;
    }
  }
  return added;
}
