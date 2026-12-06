-- Pre-generated deep dives (queued by research, lower priority) don't count against the on-demand daily cap.
ALTER TABLE deepdives ADD COLUMN IF NOT EXISTS pregen boolean NOT NULL DEFAULT false;
-- Article-level animations: linked to an item instead of (or as well as) a goal topic.
ALTER TABLE animations ALTER COLUMN goal_id DROP NOT NULL;
ALTER TABLE animations ADD COLUMN IF NOT EXISTS item_id uuid REFERENCES content_items(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS animations_item_idx ON animations (item_id, created_at DESC) WHERE item_id IS NOT NULL;
