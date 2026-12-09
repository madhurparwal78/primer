import { z } from "zod";
import { tx } from "@/lib/db";
import { apiError, authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPORT_REASONS = ["wrong", "broken_link", "off_topic", "thin", "other"] as const;
const Body = z.object({
  goalId: z.guid(),
  itemId: z.guid(),
  reason: z.enum(REPORT_REASONS),
  note: z.string().trim().max(500).optional(),
});
const FIELDS = { reason: "Pick a reason for the report.", note: "Notes can be up to 500 characters." };
const GONE = "We couldn't find that card. It may have been removed.";

/**
 * Report a card (linked to the caller's goal, not hidden) with a reason. One transaction: a 'report' interaction (hides the card in that goal's feed) and the
 * caller's item_reports row (one per user and item; reporting again replaces the reason and reopens it).
 */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, FIELDS);
  if ("response" in body) return body.response;
  const { goalId, itemId, reason, note } = body.data;
  const done = await tx(async (c) => {
    const { rowCount } = await c.query(
      `INSERT INTO interactions (user_id, goal_id, item_id, kind)
       SELECT $1, g.id, gi.item_id, 'report' FROM goals g JOIN goal_items gi ON gi.goal_id = g.id JOIN content_items ci ON ci.id = gi.item_id
        WHERE g.id = $2 AND g.user_id = $1 AND gi.item_id = $3 AND ci.hidden_at IS NULL`,
      [user.id, goalId, itemId],
    );
    if (!rowCount) return false;
    await c.query(
      `INSERT INTO item_reports (user_id, item_id, goal_id, reason, note) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, item_id) DO UPDATE
         SET goal_id = EXCLUDED.goal_id, reason = EXCLUDED.reason, note = EXCLUDED.note, created_at = now(), resolved_at = NULL`,
      [user.id, itemId, goalId, reason, note || null],
    );
    return true;
  });
  if (!done) return apiError("not_found", 404, GONE);
  return Response.json({ ok: true }, { status: 201 });
});
