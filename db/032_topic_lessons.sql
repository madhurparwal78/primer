-- Beginner mini-lessons: one shared content_items row (type 'lesson') per normalized topic + level, keyed by
-- external_id 'lesson:<level>:<topic>'. lesson = {example, image, sources}; the rest uses the usual columns
-- (summary = what it is, flow = how it works, key_points, quiz_questions = the quick check).
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS lesson jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS content_items_lesson_key ON content_items (external_id) WHERE type = 'lesson';
