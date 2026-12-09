import { z } from "zod";
import { tx } from "@/lib/db";
import { syncSaved } from "@/lib/board";
import { apiError, authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QUESTION_KINDS = ["confident", "practice_again"] as const;
// 'report' is not here: POST /api/reports records it with a reason.
const Body = z.object({
  goalId: z.guid(),
  itemId: z.guid().optional(),
  questionId: z.guid().optional(),
  kind: z.enum(["view", "like", "unlike", "save", "unsave", "skip", "complete", "got_it", "not_yet", ...QUESTION_KINDS]),
  dwellMs: z.number().int().min(0).max(86_400_000).optional(),
}).refine((b) => (QUESTION_KINDS.includes(b.kind as never) ? b.questionId && !b.itemId : b.itemId && !b.questionId), { path: ["kind"] });

const GONE = "We couldn't find that card. It may have been removed.";

/**
 * Item interactions need an itemId linked to the caller's goal; interview answers ('confident' | 'practice_again') need the caller's own questionId.
 * save/unsave also update the Board in the same transaction (see syncSaved).
 */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body);
  if ("response" in body) return body.response;
  const { goalId, itemId, questionId, kind, dwellMs } = body.data;
  const hiddenOk = kind !== "save"; // a hidden card can't be saved again, but can still be unsaved, liked, viewed…
  try {
    const done = await tx(async (c) => {
      const { rowCount } = questionId
        ? await c.query(
            `INSERT INTO interactions (user_id, goal_id, question_id, kind, dwell_ms)
             SELECT $1, iq.goal_id, iq.id, $4, $5 FROM interview_questions iq WHERE iq.id = $3 AND iq.goal_id = $2 AND iq.user_id = $1`,
            [user.id, goalId, questionId, kind, dwellMs ?? null],
          )
        : await c.query(
            `INSERT INTO interactions (user_id, goal_id, item_id, kind, dwell_ms)
             SELECT $1, g.id, gi.item_id, $4, $5 FROM goals g JOIN goal_items gi ON gi.goal_id = g.id JOIN content_items ci ON ci.id = gi.item_id
              WHERE g.id = $2 AND g.user_id = $1 AND gi.item_id = $3 AND ($6 OR ci.hidden_at IS NULL)`,
            [user.id, goalId, itemId, kind, dwellMs ?? null, hiddenOk],
          );
      if (!rowCount) return false;
      if (itemId && (kind === "save" || kind === "unsave")) await syncSaved(c, user.id, goalId, itemId, kind);
      return true;
    });
    if (!done) return apiError("not_found", 404, GONE);
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return apiError("not_found", 404, GONE);
    throw e;
  }
  return Response.json({ ok: true }, { status: 201 });
});
