import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { clip, nameTheSource } from "@/lib/rag";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ goalId: z.guid(), choiceIndex: z.number().int().min(0) });

export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, Body, { choiceIndex: "Pick one of the answers." });
  if ("response" in body) return body.response;
  const { goalId, choiceIndex } = body.data;
  const [quiz] = await q<{ item_id: string; answer_index: number; explanation: string; choices: string[]; title: string }>(
    `SELECT qq.item_id, qq.answer_index, qq.explanation, qq.choices, ci.title
       FROM quiz_questions qq JOIN content_items ci ON ci.id = qq.item_id WHERE qq.id = $1`,
    [id],
  );
  if (!quiz) return notFound();
  if (choiceIndex >= quiz.choices.length) return apiError("invalid_choice_index", 400, "Pick one of the answers.");
  const correct = choiceIndex === quiz.answer_index;
  try {
    const rows = await q(
      `INSERT INTO interactions (user_id, goal_id, item_id, quiz_id, kind)
       SELECT $1, id, $3, $4, $5 FROM goals WHERE id = $2 AND user_id = $1 RETURNING 1`,
      [user.id, goalId, quiz.item_id, id, correct ? "quiz_correct" : "quiz_wrong"],
    );
    if (!rows.length) return notFound();
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return notFound();
    throw e;
  }
  const title = clip(quiz.title, 80);
  // Older stored explanations may say "according to this guide": name the card instead.
  const explanation = nameTheSource({ question: "", explanation: quiz.explanation.trim() }, title)!.explanation ||
    `The answer is "${quiz.choices[quiz.answer_index]}" — see "${title}".`;
  return Response.json({ correct, answerIndex: quiz.answer_index, explanation });
});
