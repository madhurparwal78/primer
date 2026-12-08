-- Timed tests, application timeline, and on-demand MCQ top-ups.

-- A test is a snapshot of questions drawn from the goal's quiz_questions / interview_questions. `questions` holds the
-- answers too: the API strips answerIndex/explanation/outline until submitted_at is set.
CREATE TABLE IF NOT EXISTS test_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('topic', 'interview', 'mixed')),
  title text NOT NULL,
  questions jsonb NOT NULL,
  duration_sec int NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  score real,
  per_topic jsonb NOT NULL DEFAULT '[]',
  overtime boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS test_attempts_user_idx ON test_attempts (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS test_attempts_goal_idx ON test_attempts (goal_id, started_at DESC);

-- MCQs written on request (POST /api/goals/[id]/questions/generate) rather than during research.
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS generated boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS question_gens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  added int NOT NULL DEFAULT 0,
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS question_gens_user_idx ON question_gens (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS question_gens_goal_idx ON question_gens (goal_id, created_at DESC);

ALTER TABLE applications ADD COLUMN IF NOT EXISTS interview_at timestamptz;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS follow_up_at timestamptz;
UPDATE applications SET follow_up_at = applied_at + interval '7 days' WHERE status = 'applied' AND applied_at IS NOT NULL AND follow_up_at IS NULL;

CREATE TABLE IF NOT EXISTS application_events (
  id bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('created', 'status', 'note', 'interview_scheduled', 'prepared')),
  from_status text,
  to_status text,
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS application_events_app_idx ON application_events (application_id, at);
-- Backfill: one 'created' event per existing application.
INSERT INTO application_events (application_id, kind, to_status, at)
SELECT a.id, 'created', a.status, a.created_at FROM applications a
 WHERE NOT EXISTS (SELECT 1 FROM application_events e WHERE e.application_id = a.id);
