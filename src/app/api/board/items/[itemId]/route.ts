import { z } from "zod";
import { q } from "@/lib/db";
import { BOARD_MESSAGES, BoardFields, boardEntry } from "@/lib/board";
import { authed, notFound, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ goalId: z.guid(), status: BoardFields.status.optional(), note: BoardFields.note.optional(), position: BoardFields.position.optional() });
type Ctx = { params: Promise<{ itemId: string }> };

/**
 * Upsert the caller's entry for an item and return it ({entry}). An existing entry keeps its goal and any field not
 * sent. 404 unless goalId is the caller's and the (visible) item is linked to it.
 */
export const PUT = authed(async (user, req, { params }: Ctx) => {
  const { itemId } = await params;
  if (!z.guid().safeParse(itemId).success) return notFound();
  const body = await readJson(req, Body, BOARD_MESSAGES);
  if ("response" in body) return body.response;
  const { goalId, status, note, position } = body.data;
  const [row] = await q<{ id: string }>(
    `INSERT INTO board_entries (user_id, item_id, goal_id, title, url, status, note, position)
     SELECT $1, ci.id, g.id, left(coalesce(nullif(btrim(ci.title), ''), ci.canonical_url), 300), ci.canonical_url,
            coalesce($4, 'todo'), coalesce($5, ''), coalesce($6::float8, 0)
       FROM goals g JOIN goal_items gi ON gi.goal_id = g.id JOIN content_items ci ON ci.id = gi.item_id
      WHERE g.id = $3 AND g.user_id = $1 AND ci.id = $2 AND ci.hidden_at IS NULL
     ON CONFLICT (user_id, item_id) WHERE item_id IS NOT NULL DO UPDATE SET
       goal_id = coalesce(board_entries.goal_id, EXCLUDED.goal_id), status = coalesce($4, board_entries.status),
       note = coalesce($5, board_entries.note), position = coalesce($6::float8, board_entries.position),
       updated_at = CASE WHEN $4::text IS NULL AND $5::text IS NULL AND $6::float8 IS NULL THEN board_entries.updated_at ELSE now() END
     RETURNING id`,
    [user.id, itemId, goalId, status ?? null, note ?? null, position ?? null],
  );
  if (!row) return notFound();
  return Response.json({ entry: await boardEntry(user.id, row.id) });
});
