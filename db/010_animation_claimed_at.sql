-- When the render job claimed the row: lets the reaper fail renders orphaned by a dead worker (not ones still queued).
ALTER TABLE animations ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
