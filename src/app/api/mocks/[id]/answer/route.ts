import { config } from "@/lib/config";
import { z } from "zod";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { AnswerBody, submitAnswer } from "@/lib/mock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ERRORS = {
  done: [409, "This mock interview is finished. Start a new one to keep practising."],
  bad_turn: [400, "That question isn't part of this mock interview."],
  no_follow_up: [409, "There's no follow-up question to answer yet."],
  already_answered: [409, "You've already answered that one. Move on to the next question."],
  busy: [409, "Your last answer is still being scored. Give it a moment."],
  daily_limit: [429, `You can get up to ${config.MOCK_DAILY_CAP} answers scored a day. Try again tomorrow.`],
} as const;

/** Submit an answer (or a follow-up answer) for scoring. 202 {id}; poll GET /api/mocks/[id]. */
export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, AnswerBody, { turn: "Pick a question to answer.", answer: "Write an answer (up to 8,000 characters).", isFollowUp: "isFollowUp must be true or false." });
  if ("response" in body) return body.response;
  const r = await submitAnswer(user.id, id, body.data);
  if (r === "not_found") return notFound();
  if (typeof r === "string") return apiError(r, ERRORS[r][0], ERRORS[r][1]);
  return Response.json(r, { status: 202 });
});
