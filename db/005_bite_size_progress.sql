-- Bite-size cards: one-line "about" / "learn" + 2-4 grounded key points per item.
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS about text;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS learn text;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS key_points text[] NOT NULL DEFAULT '{}';
-- Live research progress (ResearchProgress) for the UI.
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS progress jsonb;
-- Job-description goals.
ALTER TABLE goals ADD COLUMN IF NOT EXISTS context text CHECK (char_length(context) <= 20000);
