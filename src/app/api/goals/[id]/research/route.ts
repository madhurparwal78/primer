import { z } from "zod";
import { apiError, authed, notFound, ownsGoal } from "@/lib/http";
import { requestResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return apiError("json_required", 415);
  const { id } = await params;
  if (!z.guid().safeParse(id).success || !(await ownsGoal(user.id, id))) return notFound();
  const r = await requestResearch(id);
  if ("error" in r) return apiError(r.code, r.status, r.error);
  return Response.json({ runId: r.runId }, { status: 202 });
});
