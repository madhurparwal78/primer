import { z } from "zod";
import { q, LOCAL_USER } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ goalId: z.guid(), choiceIndex: z.number().int().min(0) });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "not found" }, { status: 404 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  const { goalId, choiceIndex } = parsed.data;
  const [quiz] = await q<{ item_id: string; answer_index: number; explanation: string }>(
    `SELECT item_id, answer_index, explanation FROM quiz_questions WHERE id = $1`,
    [id],
  );
  if (!quiz) return Response.json({ error: "not found" }, { status: 404 });
  const correct = choiceIndex === quiz.answer_index;
  try {
    await q(
      `INSERT INTO interactions (user_id, goal_id, item_id, quiz_id, kind) VALUES ($1, $2, $3, $4, $5)`,
      [LOCAL_USER, goalId, quiz.item_id, id, correct ? "quiz_correct" : "quiz_wrong"],
    );
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return Response.json({ error: "goal not found" }, { status: 404 });
    throw e;
  }
  return Response.json({ correct, answerIndex: quiz.answer_index, explanation: quiz.explanation });
}
