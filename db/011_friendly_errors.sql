-- error / progress.message are shown to learners (plain language); the technical cause is kept here for debugging.
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS error_detail text;
ALTER TABLE deepdives ADD COLUMN IF NOT EXISTS error_detail text;
