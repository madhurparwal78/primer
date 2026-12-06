import { z } from "zod";
import { authed, readJson } from "@/lib/http";
import { wipeUser } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ confirm: z.literal("DELETE MY DATA") });

/** Delete the caller's goals, progress, resume and research runs; content no one else uses is GC'd. */
export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, { confirm: 'Type "DELETE MY DATA" to confirm.' });
  if ("response" in body) return body.response;
  await wipeUser(user.id);
  return Response.json({ ok: true });
});
