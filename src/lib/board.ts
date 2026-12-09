import type { PoolClient } from "pg";
import { z } from "zod";
import { q } from "@/lib/db";
import type { BoardEntry, BoardLiked } from "@/lib/types";

export const BOARD_STATUSES = ["todo", "doing", "done"] as const;
export const BoardFields = {
  title: z.string().trim().min(1).max(300),
  status: z.enum(BOARD_STATUSES),
  note: z.string().max(20_000),
  position: z.number().finite(),
};
export const BOARD_MESSAGES: Record<string, string> = {
  title: "Give it a title of up to 300 characters.",
  note: "Notes can be up to 20,000 characters.",
  body: "Comments need 1 to 2,000 characters.",
  status: "Pick To explore, In progress or Done.",
};

/** SQL: is the user's latest save/unsave of an item, across all goals, 'save'? Shared by the feed and the Board. */
export const savedSql = (user: string, item: string) =>
  `coalesce((SELECT kind = 'save' FROM interactions si WHERE si.user_id = ${user} AND si.item_id = ${item} AND si.kind IN ('save', 'unsave')
             ORDER BY si.created_at DESC, si.id DESC LIMIT 1), false)`;

/**
 * Keep the Board in step with a save/unsave just inserted (same transaction). Save upserts the entry under that goal,
 * keeping its status and note. Unsave deletes it only when the item is no longer saved in any goal and the entry has
 * no note and no comments.
 */
export async function syncSaved(c: PoolClient, userId: string, goalId: string, itemId: string, kind: "save" | "unsave") {
  if (kind === "save") {
    await c.query(
      `INSERT INTO board_entries (user_id, item_id, goal_id, title, url)
       SELECT $1, id, $3, left(coalesce(nullif(btrim(title), ''), canonical_url), 300), canonical_url FROM content_items WHERE id = $2
       ON CONFLICT (user_id, item_id) WHERE item_id IS NOT NULL
       DO UPDATE SET goal_id = EXCLUDED.goal_id, title = EXCLUDED.title, url = EXCLUDED.url, updated_at = now()`,
      [userId, itemId, goalId],
    );
    return;
  }
  await c.query(
    `DELETE FROM board_entries be WHERE be.user_id = $1 AND be.item_id = $2 AND be.note = ''
        AND NOT EXISTS (SELECT 1 FROM board_comments bc WHERE bc.entry_id = be.id) AND NOT ${savedSql("$1", "$2")}`,
    [userId, itemId],
  );
}

export type BoardFilter = "all" | "saved" | "liked" | "notes";

// An item an admin hid stays on its owner's Board (their note and comments are theirs) as removed: no link or summary.
const ENTRY_SQL = `SELECT be.id, be.item_id AS "itemId", be.title, CASE WHEN ci.hidden_at IS NULL THEN be.url END AS url,
       CASE WHEN ci.hidden_at IS NULL THEN nullif(ci.summary, '') END AS summary, ci.source, ci.hidden_at IS NOT NULL AS removed,
       be.goal_id AS "goalId", g.title AS "goalTitle", be.item_id IS NOT NULL AND ${savedSql("be.user_id", "be.item_id")} AS saved,
       be.status, be.note, (SELECT count(*)::int FROM board_comments bc WHERE bc.entry_id = be.id) AS "commentCount",
       be.updated_at AS "updatedAt"
  FROM board_entries be LEFT JOIN content_items ci ON ci.id = be.item_id LEFT JOIN goals g ON g.id = be.goal_id
 WHERE be.user_id = $1`;

/** One of the user's entries in the GET /api/board shape, or undefined. */
export const boardEntry = async (userId: string, id: string) =>
  (await q<BoardEntry>(`${ENTRY_SQL} AND be.id = $2`, [userId, id]))[0];

/** GET /api/board: entries (all / saved items / free notes; hidden items flagged removed) or the liked list (hidden items left out). */
export async function getBoard(userId: string, filter: BoardFilter, goalId: string | null): Promise<{ entries: BoardEntry[]; liked: BoardLiked[] }> {
  if (filter === "liked") {
    const liked = await q<BoardLiked>(
      `SELECT l.item_id AS "itemId", ci.title, ci.canonical_url AS url, nullif(ci.summary, '') AS summary, l.goal_id AS "goalId",
              ${savedSql("$1", "l.item_id")} AS saved
         FROM (SELECT DISTINCT ON (item_id) item_id, goal_id, kind, created_at FROM interactions
                WHERE user_id = $1 AND item_id IS NOT NULL AND kind IN ('like', 'unlike') ORDER BY item_id, created_at DESC, id DESC) l
         JOIN content_items ci ON ci.id = l.item_id
        WHERE l.kind = 'like' AND ci.hidden_at IS NULL AND ($2::uuid IS NULL OR l.goal_id = $2)
        ORDER BY l.created_at DESC`,
      [userId, goalId],
    );
    return { entries: [], liked };
  }
  const where = { all: "", saved: ` AND be.item_id IS NOT NULL AND ${savedSql("be.user_id", "be.item_id")}`, notes: " AND be.item_id IS NULL" }[filter];
  const entries = await q<BoardEntry>(
    `${ENTRY_SQL}${where} AND ($2::uuid IS NULL OR be.goal_id = $2) ORDER BY be.position, be.updated_at DESC`,
    [userId, goalId],
  );
  return { entries, liked: [] };
}
