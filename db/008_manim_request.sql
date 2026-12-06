-- The Manim request turn, so the render job can replay the conversation (few-shot + request + code) when it retries.
ALTER TABLE animations ADD COLUMN IF NOT EXISTS manim_request text;
