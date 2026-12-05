-- How-to / process items: 3-6 ordered short steps (NULL when the item is not a process).
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS flow text[];
-- PLAN decides whether research papers help this goal (NULL = unknown → treated as true).
ALTER TABLE goals ADD COLUMN IF NOT EXISTS academic boolean;
-- Single-user resume (no LLM; keyword match against job goals).
CREATE TABLE IF NOT EXISTS resumes (
  user_id text PRIMARY KEY REFERENCES users(id),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
