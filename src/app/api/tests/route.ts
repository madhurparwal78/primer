import { z } from "zod";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { CREATE_FIELDS, CreateTestBody, createTest, listTests } from "@/lib/tests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?goalId= narrows to one goal. Summaries only (no questions). */
export const GET = authed(async (user, req) => {
  const goalId = new URL(req.url).searchParams.get("goalId") || undefined;
  if (goalId && !z.guid().safeParse(goalId).success) return apiError("invalid_goal_id", 400, CREATE_FIELDS.goalId);
  return Response.json({ attempts: await listTests(user.id, goalId) });
});

/** Start a timed test. 201 {attempt} without answers; 422 not_enough_questions {available} when the goal has < 5. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, CreateTestBody, CREATE_FIELDS);
  if ("response" in body) return body.response;
  const r = await createTest(user.id, body.data);
  if (r === "not_found") return notFound();
  if ("available" in r) {
    return Response.json({
      error: "This goal doesn't have enough questions for a test yet. Research it, or generate more questions.",
      code: "not_enough_questions", available: r.available,
    }, { status: 422 });
  }
  return Response.json({ attempt: r }, { status: 201 });
});
