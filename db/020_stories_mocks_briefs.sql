-- B2: story bank, rubric-scored mock interviews, company brief + pitch. All PRIVATE per user.

CREATE TABLE IF NOT EXISTS stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  situation text NOT NULL DEFAULT '',
  task text NOT NULL DEFAULT '',
  action text NOT NULL DEFAULT '',
  result text NOT NULL DEFAULT '',
  metrics text[] NOT NULL DEFAULT '{}',
  competencies text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'resume_draft')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stories_user_idx ON stories (user_id, updated_at DESC);

-- Worker drafts STAR stories from a resume snapshot; drafts live here until the user saves the ones they want.
CREATE TABLE IF NOT EXISTS story_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resume jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  drafts jsonb,
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS story_drafts_user_idx ON story_drafts (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mock_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  round_type text NOT NULL CHECK (round_type IN ('behavioral', 'technical', 'system_design', 'hr', 'product', 'sales', 'case')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
  turns jsonb NOT NULL,
  overall jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mock_sessions_user_idx ON mock_sessions (user_id, created_at DESC);

-- One row per scored answer (the daily cap counts these). The answer itself lives in mock_sessions.turns.
CREATE TABLE IF NOT EXISTS mock_scorings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES mock_sessions(id) ON DELETE CASCADE,
  turn int NOT NULL,
  is_follow_up boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mock_scorings_user_idx ON mock_scorings (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mock_scorings_session_idx ON mock_scorings (session_id);

CREATE TABLE IF NOT EXISTS company_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  resume jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  result jsonb,
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_briefs_app_idx ON company_briefs (application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS company_briefs_user_idx ON company_briefs (user_id, created_at DESC);
