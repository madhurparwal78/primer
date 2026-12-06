-- Careers: interview-prep goals, private interview questions, resume tailoring, tailored resume copies, job tracker.
ALTER TABLE goals ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'learn' CHECK (kind IN ('learn', 'job', 'interview'));
UPDATE goals SET kind = 'job' WHERE context IS NOT NULL AND kind = 'learn';
-- Private snapshot of the resume text an interview goal was built from (the job text lives in goals.context).
ALTER TABLE goals ADD COLUMN IF NOT EXISTS resume_text text;

-- PRIVATE to one user: never copied into the shared content_items corpus.
CREATE TABLE IF NOT EXISTS interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  ord int NOT NULL DEFAULT 0,
  category text NOT NULL CHECK (category IN ('technical', 'system_design', 'behavioral', 'resume', 'role')),
  topic text NOT NULL,
  question text NOT NULL,
  looking_for text[] NOT NULL DEFAULT '{}',
  answer_outline text[] NOT NULL DEFAULT '{}',
  follow_ups text[] NOT NULL DEFAULT '{}',
  difficulty text NOT NULL DEFAULT 'intermediate',
  sources jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interview_questions_goal_idx ON interview_questions (goal_id, ord);
CREATE INDEX IF NOT EXISTS interview_questions_user_idx ON interview_questions (user_id);

ALTER TABLE interactions ADD COLUMN IF NOT EXISTS question_id uuid REFERENCES interview_questions(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS interactions_question_idx ON interactions (question_id) WHERE question_id IS NOT NULL;

-- Tailored resume copies: the master resume (resumes) is never overwritten.
CREATE TABLE IF NOT EXISTS resume_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  name text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resume_versions_user_idx ON resume_versions (user_id, created_at DESC);

-- On-demand tailoring jobs (worker, one LLM call each). resume/job_text are snapshots taken at request time.
CREATE TABLE IF NOT EXISTS tailor_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  job_text text NOT NULL,
  resume jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  error text,
  error_detail text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tailor_jobs_user_idx ON tailor_jobs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company text NOT NULL,
  role text NOT NULL,
  url text,
  status text NOT NULL DEFAULT 'saved' CHECK (status IN ('saved', 'applied', 'interviewing', 'offer', 'rejected')),
  notes text NOT NULL DEFAULT '',
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  resume_version_id uuid REFERENCES resume_versions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS applications_user_idx ON applications (user_id, updated_at DESC);
