-- Career profile (B1): target role family, level, region, companies. One row per user; data is a CareerProfile.
CREATE TABLE IF NOT EXISTS career_profiles (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
