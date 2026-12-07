-- Split video work: 'writing' (LLM writes/fixes the Manim code, 'animate' job) → 'rendering' (sidecar, 'render' job).
ALTER TABLE animations DROP CONSTRAINT IF EXISTS animations_render_status_check;
ALTER TABLE animations ADD CONSTRAINT animations_render_status_check
  CHECK (render_status IN ('none', 'queued', 'writing', 'rendering', 'ready', 'failed'));
ALTER TABLE animations ADD COLUMN IF NOT EXISTS queued_at timestamptz;    -- first queued (any video work)
ALTER TABLE animations ADD COLUMN IF NOT EXISTS started_at timestamptz;   -- first claimed by a worker (writing or rendering)
ALTER TABLE animations ADD COLUMN IF NOT EXISTS finished_at timestamptz;  -- ready: finished_at - started_at feeds the ETA
ALTER TABLE animations ADD COLUMN IF NOT EXISTS attempt int NOT NULL DEFAULT 0;           -- error-feedback rewrites so far (max 2)
ALTER TABLE animations ADD COLUMN IF NOT EXISTS needs_fix boolean NOT NULL DEFAULT false; -- render failed: the LLM job rewrites from render_error
UPDATE animations SET queued_at = created_at WHERE queued_at IS NULL AND render_status <> 'none';
CREATE INDEX IF NOT EXISTS animations_eta_idx ON animations (finished_at DESC) WHERE render_status = 'ready' AND started_at IS NOT NULL;
