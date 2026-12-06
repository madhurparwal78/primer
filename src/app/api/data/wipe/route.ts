import { z } from "zod";
import { readJson, route } from "@/lib/http";
import { wipeAll } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ confirm: z.literal("DELETE MY DATA") });

/** Delete all goals, progress, resume, research runs and generated content. The curated library stays. */
export const POST = route(async (req: Request) => {
  const body = await readJson(req, Body, { confirm: 'Type "DELETE MY DATA" to confirm.' });
  if ("response" in body) return body.response;
  await wipeAll();
  return Response.json({ ok: true });
});
