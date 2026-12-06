-- Hot-path indexes (feed, topic stats, toggles, quiz review) and FK indexes that make goal/item deletes cascade fast.
CREATE INDEX IF NOT EXISTS interactions_user_goal_kind_item_idx ON interactions (user_id, goal_id, kind, item_id);
CREATE INDEX IF NOT EXISTS interactions_item_idx ON interactions (item_id);
CREATE INDEX IF NOT EXISTS interactions_quiz_idx ON interactions (quiz_id) WHERE quiz_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS goal_items_item_idx ON goal_items (item_id);
CREATE INDEX IF NOT EXISTS goal_items_run_idx ON goal_items (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS deepdives_status_idx ON deepdives (status, updated_at);
CREATE INDEX IF NOT EXISTS animations_run_idx ON animations (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_items_noncurated_idx ON content_items (fetched_at) WHERE NOT curated;
CREATE INDEX IF NOT EXISTS query_cache_fetched_idx ON query_cache (fetched_at);

-- Garbage collection in one statement (one snapshot). Collects:
--   non-curated items linked to no goal (cascades their deep dives, quizzes, animations, interactions),
--   animations attached to neither a goal nor an item, search cache older than 7 days,
--   finished research runs older than 90 days except each goal's latest.
-- Items inserted after the oldest running research run started are skipped: the run links them right after inserting.
-- bytes = on-disk row sizes of what was removed (space is reused after autovacuum; MP4 files are removed by the app).
CREATE OR REPLACE FUNCTION primer_gc()
RETURNS TABLE (items int, deepdives int, animations int, cache_rows int, runs int, bytes bigint)
LANGUAGE sql AS $$
  WITH doomed AS (
    SELECT ci.id, pg_column_size(ci.*)::bigint AS sz FROM content_items ci
     WHERE NOT ci.curated
       AND NOT EXISTS (SELECT 1 FROM goal_items gi WHERE gi.item_id = ci.id)
       AND ci.fetched_at < coalesce((SELECT min(r.started_at) FROM research_runs r WHERE r.status = 'running'), 'infinity')
  ),
  dd AS (SELECT count(*)::int AS n, coalesce(sum(pg_column_size(d.*)), 0)::bigint AS sz FROM deepdives d WHERE d.item_id IN (SELECT id FROM doomed)),
  qz AS (SELECT coalesce(sum(pg_column_size(x.*)), 0)::bigint AS sz FROM quiz_questions x WHERE x.item_id IN (SELECT id FROM doomed)),
  ai AS (SELECT count(*)::int AS n, coalesce(sum(pg_column_size(a.*)), 0)::bigint AS sz FROM animations a WHERE a.item_id IN (SELECT id FROM doomed)),
  ao AS (DELETE FROM animations a WHERE a.goal_id IS NULL AND a.item_id IS NULL RETURNING pg_column_size(a.*)::bigint AS sz),
  it AS (DELETE FROM content_items ci USING doomed WHERE ci.id = doomed.id RETURNING doomed.sz),
  qc AS (DELETE FROM query_cache c WHERE c.fetched_at < now() - interval '7 days' RETURNING pg_column_size(c.*)::bigint AS sz),
  rr AS (
    DELETE FROM research_runs r
     WHERE r.created_at < now() - interval '90 days' AND r.status NOT IN ('queued', 'running')
       AND r.id <> (SELECT r2.id FROM research_runs r2 WHERE r2.goal_id = r.goal_id ORDER BY r2.created_at DESC LIMIT 1)
    RETURNING pg_column_size(r.*)::bigint AS sz
  )
  SELECT (SELECT count(*)::int FROM it),
         (SELECT n FROM dd),
         (SELECT n FROM ai) + (SELECT count(*)::int FROM ao),
         (SELECT count(*)::int FROM qc),
         (SELECT count(*)::int FROM rr),
         (SELECT coalesce(sum(sz), 0) FROM it) + (SELECT sz FROM dd) + (SELECT sz FROM qz) + (SELECT sz FROM ai)
           + (SELECT coalesce(sum(sz), 0) FROM ao) + (SELECT coalesce(sum(sz), 0) FROM qc) + (SELECT coalesce(sum(sz), 0) FROM rr);
$$;
