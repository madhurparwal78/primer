-- One saved search per user for the same query and location (any case). Existing duplicates are merged first:
-- the keeper is the most-run one, then the most recently run, then the newest. Its hits gain the others' hits (so their
-- matches still show under it) and it stays daily if any duplicate was. The rest are deleted; their runs cascade.
-- Matches are keyed by (user, listing), not by search, so none are lost.
CREATE TEMP TABLE job_search_dupes ON COMMIT DROP AS
SELECT id, first_value(id) OVER w AS keep_id, bool_or(daily) OVER (PARTITION BY user_id, lower(query), lower(coalesce(location, ''))) AS any_daily
  FROM (SELECT s.*, (SELECT count(*) FROM job_search_runs r WHERE r.search_id = s.id) AS runs FROM job_searches s) s
WINDOW w AS (PARTITION BY user_id, lower(query), lower(coalesce(location, ''))
             ORDER BY runs DESC, last_run_at DESC NULLS LAST, created_at DESC, id);

INSERT INTO job_search_hits (search_id, listing_id, first_seen_at)
SELECT d.keep_id, h.listing_id, h.first_seen_at FROM job_search_hits h JOIN job_search_dupes d ON d.id = h.search_id AND d.id <> d.keep_id
ON CONFLICT (search_id, listing_id) DO NOTHING;

UPDATE job_searches s SET daily = true FROM job_search_dupes d WHERE d.id = s.id AND d.id = d.keep_id AND d.any_daily AND NOT s.daily;

DELETE FROM job_searches s USING job_search_dupes d WHERE d.id = s.id AND d.id <> d.keep_id;

CREATE UNIQUE INDEX IF NOT EXISTS job_searches_user_query_location_key ON job_searches (user_id, lower(query), lower(coalesce(location, '')));
