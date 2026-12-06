-- Teaching role of an item (concept|visual|example|deep|news) for lesson-shaped sessions.
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS role text;

-- Per-topic animated explainers (declarative Scene; optional Manim MP4 rendered by the animator sidecar).
CREATE TABLE IF NOT EXISTS animations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  run_id uuid REFERENCES research_runs(id) ON DELETE SET NULL,   -- whose LLM budget a render fix may spend
  topic text NOT NULL,
  title text NOT NULL,
  scene jsonb NOT NULL,
  manim_code text,
  video_path text,
  render_status text NOT NULL DEFAULT 'none' CHECK (render_status IN ('none', 'queued', 'rendering', 'ready', 'failed')),
  render_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS animations_goal_idx ON animations (goal_id, topic);
CREATE INDEX IF NOT EXISTS animations_topic_idx ON animations (topic, created_at DESC);

-- "Go deeper" articles: one per item, shared across goals.
CREATE TABLE IF NOT EXISTS deepdives (
  item_id uuid PRIMARY KEY REFERENCES content_items(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  article jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deepdives_created_idx ON deepdives (created_at);
