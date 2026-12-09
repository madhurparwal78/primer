-- Role skill trends: one snapshot per role (title query + region) per day, written by the daily trends job. History for
-- "change vs 30 days ago" once the listings behind it have been purged (job_listings keeps 45 days).
CREATE TABLE IF NOT EXISTS role_skill_snapshots (
  role_key text NOT NULL,              -- normalized "title query|region"
  day date NOT NULL,
  sample_size int NOT NULL,            -- matching postings (deduped) in the 30 days before `day`
  skills jsonb NOT NULL,               -- {skill: postings naming it}
  PRIMARY KEY (role_key, day)
);
