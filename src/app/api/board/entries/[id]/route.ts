import { z } from "zod";
import { q, tx } from "@/lib/db";
import { BOARD_MESSAGES, BoardFields, boardEntry } from "@/lib/board";
import { authed, notFound, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  title: BoardFields.title.optional(), status: BoardFields.status.optional(), note: BoardFields.note.optional(), position: BoardFields.position.optional(),
});
type Ctx = { params: Promise<{ id: string }> };

/** Edit one of the caller's entries; returns {entry}. */
export const PATCH = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, Body, BOARD_MESSAGES);
  if ("response" in body) return body.response;
  const { title, status, note, position } = body.data;
  const [row] = await q(
    `UPDATE board_entries SET title = coalesce($3, title), status = coalesce($4, status), note = coalesce($5, note),
            position = coalesce($6::float8, position), updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING id`,
    [id, user.id, title ?? null, status ?? null, note ?? null, position ?? null],
  );
  if (!row) return notFound();
  return Response.json({ entry: await boardEntry(user.id, id) });
});

/** Remove an entry and its comments; its item is unsaved in every goal where it is still saved. */
export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const gone = await tx(async (c) => {
    const { rows: [row] } = await c.query<{ item_id: string | null }>(
      `DELETE FROM board_entries WHERE id = $1 AND user_id = $2 RETURNING item_id`, [id, user.id]);
    if (row?.item_id) {
      await c.query(
        `INSERT INTO interactions (user_id, goal_id, item_id, kind)
         SELECT $1, s.goal_id, $2, 'unsave' FROM (
           SELECT DISTINCT ON (goal_id) goal_id, kind FROM interactions
            WHERE user_id = $1 AND item_id = $2 AND goal_id IS NOT NULL AND kind IN ('save', 'unsave')
            ORDER BY goal_id, created_at DESC, id DESC) s
          WHERE s.kind = 'save'`,
        [user.id, row.item_id],
      );
    }
    return row;
  });
  return gone ? Response.json({ ok: true }) : notFound();
});
