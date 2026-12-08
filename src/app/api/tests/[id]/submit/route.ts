import { z } from "zod";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { SubmitBody, submitTest } from "@/lib/tests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Grade once (409 after). Late submits are accepted and flagged overtime. */
export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, SubmitBody, { answers: "Some answers don't look right. Please try again." });
  if ("response" in body) return body.response;
  const r = await submitTest(user.id, id, body.data.answers);
  if (r === "not_found") return notFound();
  if (r === "already_submitted") return apiError("already_submitted", 409, "This test was already submitted.");
  return Response.json({ attempt: r });
});
