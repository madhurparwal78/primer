import { z } from "zod";
import { tx } from "@/lib/db";
import { authed, notFound, ownerOnly, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["remove", "hide", "dismiss", "unhide"]) });
type Ctx = { params: Promise<{ itemId: string }> };

/**
 * Owner only. remove: unlink the item from the goals it was reported in; hide: hide it everywhere; dismiss: nothing
 * else. All three resolve the item's open reports. unhide: clear hidden_at (reports stay as they are).
 */
export const POST = authed(async (user, req, { params }: Ctx) => {
  if (user.role !== "owner") return ownerOnly();
  const { itemId } = await params;
  if (!z.guid().safeParse(itemId).success) return notFound();
  const body = await readJson(req, Body, { action: "Pick an action." });
  if ("response" in body) return body.response;
  const { action } = body.data;
  const result = await tx(async (c) => {
    const { rowCount } = await c.query(
      action === "hide" ? `UPDATE content_items SET hidden_at = coalesce(hidden_at, now()) WHERE id = $1`
      : action === "unhide" ? `UPDATE content_items SET hidden_at = NULL WHERE id = $1`
      : `SELECT 1 FROM content_items WHERE id = $1 FOR UPDATE`,
      [itemId],
    );
    if (!rowCount) return null;
    const removed = action !== "remove" ? 0 : (await c.query(
      `DELETE FROM goal_items gi WHERE gi.item_id = $1
          AND gi.goal_id IN (SELECT goal_id FROM item_reports WHERE item_id = $1 AND resolved_at IS NULL AND goal_id IS NOT NULL)`,
      [itemId],
    )).rowCount ?? 0;
    const resolved = action === "unhide" ? 0
      : (await c.query(`UPDATE item_reports SET resolved_at = now() WHERE item_id = $1 AND resolved_at IS NULL`, [itemId])).rowCount ?? 0;
    return { ok: true, resolved, removed };
  });
  return result ? Response.json(result) : notFound();
});
