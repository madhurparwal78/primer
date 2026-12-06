import { z } from "zod";
import { authed, notFound, readJson } from "@/lib/http";
import { resetGoal } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Start a goal over: clears its progress (views, likes, quiz answers, mastery); its cards stay. */
export const POST = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const body = await readJson(req, z.object({}));
  if ("response" in body) return body.response;
  const { id } = await params;
  if (!z.guid().safeParse(id).success || !(await resetGoal(user.id, id))) return notFound();
  return Response.json({ ok: true });
});
