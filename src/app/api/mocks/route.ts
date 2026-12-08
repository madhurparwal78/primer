import { z } from "zod";
import { apiError, authed, readJson } from "@/lib/http";
import { createMock, CreateBody, listMocks } from "@/lib/mock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FIELDS = {
  roundType: "Pick a round: behavioral, technical, system_design, hr, product, sales or case.",
  goalId: "Pick one of your goals.",
  applicationId: "Pick one of your applications.",
  questions: "Pick 3 to 6 questions (2 to 6 for system design).",
};

/** History summaries, newest first (?goalId= to filter). */
export const GET = authed(async (user, req) => {
  const goalId = new URL(req.url).searchParams.get("goalId");
  if (goalId && !z.guid().safeParse(goalId).success) return apiError("invalid_goal_id", 400, FIELDS.goalId);
  return Response.json({ mocks: await listMocks(user.id, goalId) });
});

export const POST = authed(async (user, req) => {
  const body = await readJson(req, CreateBody, FIELDS);
  if ("response" in body) return body.response;
  const session = await createMock(user.id, body.data);
  if (typeof session === "string") return apiError(session, 400, session === "invalid_goal_id" ? FIELDS.goalId : FIELDS.applicationId);
  return Response.json({ session }, { status: 201 });
});
