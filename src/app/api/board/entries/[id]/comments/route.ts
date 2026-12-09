import { z } from "zod";
import { q } from "@/lib/db";
import { BOARD_MESSAGES } from "@/lib/board";
import { authed, notFound, readJson } from "@/lib/http";
import type { BoardComment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ body: z.string().trim().min(1).max(2000) });
type Ctx = { params: Promise<{ id: string }> };
const COLS = `id, body, created_at AS "createdAt"`;

/** {comments} on one of the caller's entries, oldest first. */
export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  if (!(await q(`SELECT 1 FROM board_entries WHERE id = $1 AND user_id = $2`, [id, user.id])).length) return notFound();
  const comments = await q<BoardComment>(`SELECT ${COLS} FROM board_comments WHERE entry_id = $1 ORDER BY created_at, id`, [id]);
  return Response.json({ comments });
});

/** Add a comment (1-2,000 characters) to one of the caller's entries: 201 {comment}. */
export const POST = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const parsed = await readJson(req, Body, BOARD_MESSAGES);
  if ("response" in parsed) return parsed.response;
  const [comment] = await q<BoardComment>(
    `WITH e AS (UPDATE board_entries SET updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING id)
     INSERT INTO board_comments (entry_id, user_id, body) SELECT e.id, $2, $3 FROM e RETURNING ${COLS}`,
    [id, user.id, parsed.data.body],
  );
  return comment ? Response.json({ comment }, { status: 201 }) : notFound();
});
