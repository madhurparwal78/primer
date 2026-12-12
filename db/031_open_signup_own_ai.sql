-- Open signup. An account made with the invite code (or any account while no INVITE_CODE is set) is verified and uses the
-- owner's AI engine. One made without it is unverified: it can use everything, but AI features run on the engine it
-- brings itself (user_ai_settings; API key AES-256-GCM encrypted like app_settings). Existing accounts stay verified.
ALTER TABLE users ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT true;
ALTER TABLE users ALTER COLUMN verified SET DEFAULT false;

CREATE TABLE IF NOT EXISTS user_ai_settings (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  value jsonb NOT NULL,          -- {endpoint, model, apiKey (ciphertext)}
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Whose engine a queued job runs on (null: the owner's). Set for shared work a user caused: deep dives and animations.
ALTER TABLE deepdives ADD COLUMN IF NOT EXISTS ai_user text;
ALTER TABLE animations ADD COLUMN IF NOT EXISTS ai_user text;
-- "Test connection" by a user on their own engine (null: the owner's test).
ALTER TABLE ai_tests ADD COLUMN IF NOT EXISTS user_id text REFERENCES users(id) ON DELETE CASCADE;
