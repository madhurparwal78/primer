-- Owner-chosen AI engine (overrides .env), worker capability heartbeats, and "Test connection" jobs. Instance-level:
-- no user_id (not user data). API keys inside app_settings.value are AES-256-GCM ciphertext (src/lib/ai-settings.ts).
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  id text PRIMARY KEY,           -- hostname:pid
  role text NOT NULL,
  info jsonb NOT NULL,           -- provider in use, CLIs found + logged in, Ollama reachable + models (no secrets)
  seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  provider text NOT NULL,
  model text,
  latency_ms int,
  error text,                    -- redacted provider error
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_tests_created_idx ON ai_tests (created_at DESC);
