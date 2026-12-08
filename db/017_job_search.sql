-- Job search: a global listing cache, per-user saved searches, per-user matches, and apply prep. Nothing here submits
-- an application: the user always applies on the employer's site.

-- Global cache of listings from every source (purged after 45 days by the daily job).
CREATE TABLE IF NOT EXISTS job_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  external_id text NOT NULL,
  title text NOT NULL,
  company text NOT NULL,
  location text,
  remote boolean,
  salary text,
  url text NOT NULL,
  description text NOT NULL DEFAULT '',
  posted_at timestamptz,
  dedupe_key text NOT NULL,           -- normalized company|title|location: the same job from two sources
  embedding vector(384),
  created_at timestamptz NOT NULL DEFAULT now(),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS job_listings_dedupe_idx ON job_listings (dedupe_key, created_at);
CREATE INDEX IF NOT EXISTS job_listings_fetched_idx ON job_listings (fetched_at);

CREATE TABLE IF NOT EXISTS job_searches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query text NOT NULL,
  location text,
  remote boolean NOT NULL DEFAULT false,
  sources text[] NOT NULL DEFAULT '{}',
  companies jsonb NOT NULL DEFAULT '[]',
  daily boolean NOT NULL DEFAULT false,
  last_run_at timestamptz,
  new_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_searches_user_idx ON job_searches (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS job_search_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  search_id uuid NOT NULL REFERENCES job_searches(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  counts jsonb NOT NULL DEFAULT '{}',  -- per source: listings fetched (or "error: …")
  error text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_search_runs_search_idx ON job_search_runs (search_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_search_runs_user_idx ON job_search_runs (user_id, created_at DESC);
-- One active run per search.
CREATE UNIQUE INDEX IF NOT EXISTS job_search_runs_active_idx ON job_search_runs (search_id) WHERE status IN ('queued', 'running');

-- PRIVATE per user: fit score and status of a listing (one row per user + listing, whichever search found it).
CREATE TABLE IF NOT EXISTS job_matches (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES job_listings(id) ON DELETE CASCADE,
  score int NOT NULL,
  reasons text[] NOT NULL DEFAULT '{}',
  missing text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'applied')),
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);
-- Which searches found which listings.
CREATE TABLE IF NOT EXISTS job_search_hits (
  search_id uuid NOT NULL REFERENCES job_searches(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES job_listings(id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (search_id, listing_id)
);

ALTER TABLE applications ADD COLUMN IF NOT EXISTS applied_at timestamptz;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS listing_id uuid REFERENCES job_listings(id) ON DELETE SET NULL;
-- Snapshot of the job text for prep, so a purged listing doesn't break it.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS job_text text;

-- Apply prep (worker: one LLM call for cover letter + answers, plus one tailoring call). Snapshots at request time.
CREATE TABLE IF NOT EXISTS apply_preps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  job_text text NOT NULL,
  resume jsonb NOT NULL,
  apply_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  error text,
  error_detail text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apply_preps_app_idx ON apply_preps (application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS apply_preps_user_idx ON apply_preps (user_id, created_at DESC);
