import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Delete one of the caller's own comments. */
export const DELETE = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const rows = await q(`DELETE FROM board_comments WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, user.id]);
  return rows.length ? Response.json({ ok: true }) : notFound();
});
