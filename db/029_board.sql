-- Board (saved cards, free notes, comments), item reports with a reason, and admin "hide everywhere".
CREATE TABLE board_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid REFERENCES content_items(id) ON DELETE SET NULL,   -- null for a free note, or after the item is deleted
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),     -- snapshot of the item title, or the note title
  url text,                                                        -- snapshot of the item URL
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 20000),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  position double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX board_entries_user_item ON board_entries (user_id, item_id) WHERE item_id IS NOT NULL;
CREATE INDEX board_entries_user ON board_entries (user_id, status, position);
CREATE TABLE board_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES board_entries(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX board_comments_entry ON board_comments (entry_id, created_at);
CREATE TABLE item_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('wrong','broken_link','off_topic','thin','other')),
  note text CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz,
  UNIQUE (user_id, item_id)
);
CREATE INDEX item_reports_open ON item_reports (item_id) WHERE resolved_at IS NULL;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS hidden_at timestamptz;

-- Backfill: every item whose latest save/unsave (across all goals) is 'save' gets an entry under that save's goal.
INSERT INTO board_entries (user_id, item_id, goal_id, title, url, created_at, updated_at)
SELECT s.user_id, s.item_id, s.goal_id, left(coalesce(nullif(btrim(ci.title), ''), ci.canonical_url), 300), ci.canonical_url, s.created_at, s.created_at
  FROM (SELECT DISTINCT ON (user_id, item_id) user_id, item_id, goal_id, kind, created_at
          FROM interactions WHERE kind IN ('save', 'unsave') AND item_id IS NOT NULL
         ORDER BY user_id, item_id, created_at DESC, id DESC) s
  JOIN content_items ci ON ci.id = s.item_id
 WHERE s.kind = 'save';

-- Curated list cards stored "<heading path>: <title> <description>" as their summary; keep only the description (the
-- heading path stays in topic, which search_tsv and library linking read).
UPDATE content_items ci
   SET summary = btrim(regexp_replace(CASE WHEN lower(left(x.rest, length(ci.title))) = lower(ci.title) THEN substr(x.rest, length(ci.title) + 1) ELSE x.rest END,
                                      '^[[:space:]:|,.–—-]+', ''))
  FROM (SELECT id, substr(summary, length(topic) + 3) AS rest FROM content_items
         WHERE curated AND type = 'resource' AND topic IS NOT NULL AND left(summary, length(topic) + 2) = topic || ': ') x
 WHERE ci.id = x.id;
