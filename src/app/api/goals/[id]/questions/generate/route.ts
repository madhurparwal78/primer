import { z } from "zod";
import { q } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError, authed, notFound, ownsGoal } from "@/lib/http";
import { GEN_FAILED, requestQuestionGen } from "@/lib/question-gen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const owned = async (userId: string, id: string) => z.guid().safeParse(id).success && (await ownsGoal(userId, id));

/** Queue up to 10 new grounded MCQs from the goal's stored items. 202 {id}; poll GET. */
export const POST = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!(await owned(user.id, id))) return notFound();
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM goal_items WHERE goal_id = $1`, [id]);
  if (!n) return apiError("no_items", 422, "Research this goal first, then generate questions from what it found.");
  const r = await requestQuestionGen(user.id, id).catch(() => "enqueue_failed" as const);
  if (r === "enqueue_failed") return apiError("enqueue_failed", 503, GEN_FAILED);
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can generate questions ${config.QUESTION_GEN_DAILY_CAP} times a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

/** Latest top-up for this goal: {status: none|queued|running|ready|failed, added?, error?}. */
export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!(await owned(user.id, id))) return notFound();
  const [row] = await q<{ id: string; status: string; added: number; error: string | null }>(
    `SELECT id, status, added, error FROM question_gens WHERE goal_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`, [id, user.id]);
  if (!row) return Response.json({ status: "none" });
  return Response.json({ id: row.id, status: row.status, added: row.added, ...(row.error ? { error: row.error } : {}) });
});
