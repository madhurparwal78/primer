-- Unfinished stories survive a reload: a draft may still contain fill-in prompts ("[add detail]"); a saved story may not.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS draft boolean NOT NULL DEFAULT false;
