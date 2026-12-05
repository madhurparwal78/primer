-- At most one queued/running research run per goal (closes the enqueue race).
-- Reap stale/duplicate active rows first so the index can be built on existing data.
UPDATE research_runs SET status = 'failed', error = 'worker lost', finished_at = now()
 WHERE status IN ('queued', 'running') AND created_at < now() - interval '1 hour';
UPDATE research_runs SET status = 'failed', error = 'superseded', finished_at = now()
 WHERE status IN ('queued', 'running')
   AND id NOT IN (SELECT DISTINCT ON (goal_id) id FROM research_runs
                   WHERE status IN ('queued', 'running') ORDER BY goal_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS research_runs_one_active_idx ON research_runs (goal_id) WHERE status IN ('queued', 'running');
