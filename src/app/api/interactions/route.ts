import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QUESTION_KINDS = ["confident", "practice_again"] as const;
const Body = z.object({
  goalId: z.guid(),
  itemId: z.guid().optional(),
  questionId: z.guid().optional(),
  kind: z.enum(["view", "like", "unlike", "save", "unsave", "skip", "complete", "report", "got_it", "not_yet", ...QUESTION_KINDS]),
  dwellMs: z.number().int().min(0).max(86_400_000).optional(),
}).refine((b) => (QUESTION_KINDS.includes(b.kind as never) ? b.questionId && !b.itemId : b.itemId && !b.questionId), { path: ["kind"] });

const GONE = "We couldn't find that card. It may have been removed.";

/** Item interactions need itemId; interview answers ('confident' | 'practice_again') need the caller's own questionId. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body);
  if ("response" in body) return body.response;
  const { goalId, itemId, questionId, kind, dwellMs } = body.data;
  try {
    const rows = questionId
      ? await q(
          `INSERT INTO interactions (user_id, goal_id, question_id, kind, dwell_ms)
           SELECT $1, iq.goal_id, iq.id, $4, $5 FROM interview_questions iq WHERE iq.id = $3 AND iq.goal_id = $2 AND iq.user_id = $1 RETURNING 1`,
          [user.id, goalId, questionId, kind, dwellMs ?? null],
        )
      : await q(
          `INSERT INTO interactions (user_id, goal_id, item_id, kind, dwell_ms)
           SELECT $1, id, $3, $4, $5 FROM goals WHERE id = $2 AND user_id = $1 RETURNING 1`,
          [user.id, goalId, itemId, kind, dwellMs ?? null],
        );
    if (!rows.length) return apiError("not_found", 404, GONE);
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return apiError("not_found", 404, GONE);
    throw e;
  }
  return Response.json({ ok: true }, { status: 201 });
});
