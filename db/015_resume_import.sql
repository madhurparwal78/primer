-- Resume import: uploaded files are never stored; only their extracted text, until the job finishes.
CREATE TABLE IF NOT EXISTS resume_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  text text,
  draft jsonb,
  warnings text[] NOT NULL DEFAULT '{}',
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resume_imports_user_idx ON resume_imports (user_id, created_at DESC);
