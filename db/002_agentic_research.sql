ALTER TABLE goal_items ADD COLUMN IF NOT EXISTS topic text;      -- goal topic the item was assigned to (best cosine)
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS trace jsonb;   -- ResearchTrace
