import { z } from "zod";
import { apiError, authed, notFound } from "@/lib/http";
import { finishMock } from "@/lib/mock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Close the mock with the overall rubric (average of the scored answers, top improve points). */
export const POST = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const r = z.guid().safeParse(id).success ? await finishMock(user.id, id) : "not_found";
  if (r === "not_found") return notFound();
  if (r === "nothing_scored") return apiError("nothing_scored", 422, "Answer at least one question and wait for its score, then finish.");
  return Response.json({ session: r });
});
