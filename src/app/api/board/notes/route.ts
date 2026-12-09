import { z } from "zod";
import { q } from "@/lib/db";
import { BOARD_MESSAGES, BoardFields, boardEntry } from "@/lib/board";
import { authed, notFound, ownsGoal, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ title: BoardFields.title, note: BoardFields.note.optional(), goalId: z.guid().optional() });

/** A free note (no item) in To explore. 201 {entry}; 404 if goalId isn't the caller's. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, BOARD_MESSAGES);
  if ("response" in body) return body.response;
  const { title, note, goalId } = body.data;
  if (goalId && !(await ownsGoal(user.id, goalId))) return notFound();
  const [{ id }] = await q<{ id: string }>(
    `INSERT INTO board_entries (user_id, goal_id, title, note) VALUES ($1, $2, $3, $4) RETURNING id`,
    [user.id, goalId ?? null, title, note ?? ""],
  );
  return Response.json({ entry: await boardEntry(user.id, id) }, { status: 201 });
});
