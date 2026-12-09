import { q, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import { ITEM_COLS } from "@/lib/feed";
import { REL } from "@/lib/rag";
import type { FeedCandidate } from "@/lib/types";

/** Hybrid FTS + vector search fused with Reciprocal Rank Fusion (k=60); weak vector-only hits are dropped. */
export async function hybridSearch(goalId: string | null, query: string, limit = 20): Promise<FeedCandidate[]> {
  const [vec] = await embed([query]);
  const scope = `hidden_at IS NULL AND ($3::uuid IS NULL OR id IN (SELECT item_id FROM goal_items WHERE goal_id = $3))`;
  return q<FeedCandidate>(
    `WITH fts AS (
       SELECT id, row_number() OVER (ORDER BY rank DESC) AS r FROM (
         SELECT id, ts_rank(search_tsv, plainto_tsquery('english', $1)) AS rank FROM content_items
          WHERE search_tsv @@ plainto_tsquery('english', $1) AND ${scope}
          ORDER BY rank DESC LIMIT 50) f),
     vec AS (
       SELECT id, d, row_number() OVER (ORDER BY d) AS r FROM (
         SELECT id, embedding <=> $2::vector AS d FROM content_items
          WHERE embedding IS NOT NULL AND ${scope}
          ORDER BY d LIMIT 50) v),
     fused AS (
       SELECT id, coalesce(1.0 / (60 + fts.r), 0) + coalesce(1.0 / (60 + vec.r), 0) AS rrf
         FROM fts FULL JOIN vec USING (id)
        WHERE fts.r IS NOT NULL OR 1 - vec.d >= $5)
     SELECT ${ITEM_COLS}, ci.topic, 0::real AS relevance
       FROM fused JOIN content_items ci ON ci.id = fused.id
      ORDER BY fused.rrf DESC LIMIT $4`,
    [query, toVec(vec), goalId, limit, REL.SEARCH_VEC],
  );
}
