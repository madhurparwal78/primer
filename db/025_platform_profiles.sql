-- P1: the user's own LinkedIn / Indeed / Naukri profiles (one per platform), their imports and rewrite jobs. PRIVATE.
CREATE TABLE IF NOT EXISTS platform_profiles (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('linkedin', 'indeed', 'naukri')),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, platform)
);

-- Uploaded files are never stored; `text` holds only the leftover text for the model and is cleared when the job ends.
CREATE TABLE IF NOT EXISTS platform_profile_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('linkedin', 'indeed', 'naukri')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  text text,
  draft jsonb,
  warnings text[] NOT NULL DEFAULT '{}',
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_profile_imports_user_idx ON platform_profile_imports (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_profile_rewrites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('linkedin', 'indeed', 'naukri')),
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  input jsonb NOT NULL,          -- snapshot: {profile, resume, jobText, roleTitle}
  result jsonb,
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_profile_rewrites_user_idx ON platform_profile_rewrites (user_id, platform, created_at DESC);
