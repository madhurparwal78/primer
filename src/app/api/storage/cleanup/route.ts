import { z } from "zod";
import { authed, ownerOnly, readJson } from "@/lib/http";
import { collectGarbage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner only (global GC). Free space: content no goal uses, old search cache and old research runs, orphaned videos. Curated library stays. */
export const POST = authed(async (user, req) => {
  if (user.role !== "owner") return ownerOnly();
  const body = await readJson(req, z.object({}));
  if ("response" in body) return body.response;
  return Response.json({ ok: true, freed: await collectGarbage() });
});
