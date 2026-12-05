CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ponytail: single-user local mode; add auth + RLS before a hosted multi-user deploy.
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO users (id) VALUES ('local') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id),
  title text NOT NULL,
  level text NOT NULL DEFAULT 'beginner',          -- beginner|intermediate|advanced
  minutes_per_day int NOT NULL DEFAULT 20,
  formats text[] NOT NULL DEFAULT '{}',              -- subset of content types
  topics jsonb NOT NULL DEFAULT '[]',                -- [{name, order}] from research plan
  embedding vector(384),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS research_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued',             -- queued|running|succeeded|failed
  mode text,                                         -- library|full
  items_added int NOT NULL DEFAULT 0,
  items_linked int NOT NULL DEFAULT 0,
  llm_calls int NOT NULL DEFAULT 0,
  input_tokens int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS research_runs_goal_idx ON research_runs (goal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS content_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,                                -- paper|video|article|news|resource
  canonical_url text NOT NULL UNIQUE,
  external_id text,                                  -- arXiv id, YouTube video id
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  source text NOT NULL,                              -- arxiv|youtube|hn|searxng|github:<repo>
  topic text,
  difficulty text,                                   -- beginner|intermediate|advanced
  quality real NOT NULL DEFAULT 0.5,
  curated boolean NOT NULL DEFAULT false,
  license text,
  attribution text,
  published_at timestamptz,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  embedding vector(384),
  search_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(topic, ''))
  ) STORED
);
CREATE INDEX IF NOT EXISTS content_items_embedding_idx ON content_items USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS content_items_tsv_idx ON content_items USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS content_items_source_idx ON content_items (source, fetched_at);

CREATE TABLE IF NOT EXISTS goal_items (
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  relevance real NOT NULL,
  run_id uuid REFERENCES research_runs(id) ON DELETE SET NULL,
  PRIMARY KEY (goal_id, item_id)
);

CREATE TABLE IF NOT EXISTS quiz_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  question text NOT NULL,
  choices text[] NOT NULL,
  answer_index int NOT NULL,
  explanation text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS quiz_questions_item_idx ON quiz_questions (item_id);

CREATE TABLE IF NOT EXISTS interactions (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  goal_id uuid REFERENCES goals(id) ON DELETE CASCADE,
  item_id uuid REFERENCES content_items(id) ON DELETE CASCADE,
  quiz_id uuid REFERENCES quiz_questions(id) ON DELETE CASCADE,
  kind text NOT NULL,                                -- view|like|save|skip|complete|report|quiz_correct|quiz_wrong
  dwell_ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interactions_user_goal_idx ON interactions (user_id, goal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS query_cache (
  query_hash text NOT NULL,
  connector text NOT NULL,
  results jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (query_hash, connector)
);
