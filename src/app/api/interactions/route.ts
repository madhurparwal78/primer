import { z } from "zod";
import { q, LOCAL_USER } from "@/lib/db";
import { apiError, readJson, route } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  goalId: z.guid(),
  itemId: z.guid(),
  kind: z.enum(["view", "like", "unlike", "save", "unsave", "skip", "complete", "report", "got_it", "not_yet"]),
  dwellMs: z.number().int().min(0).max(86_400_000).optional(),
});

export const POST = route(async (req: Request) => {
  const body = await readJson(req, Body);
  if ("response" in body) return body.response;
  const { goalId, itemId, kind, dwellMs } = body.data;
  try {
    await q(
      `INSERT INTO interactions (user_id, goal_id, item_id, kind, dwell_ms) VALUES ($1, $2, $3, $4, $5)`,
      [LOCAL_USER, goalId, itemId, kind, dwellMs ?? null],
    );
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return apiError("not_found", 404, "We couldn't find that card. It may have been removed.");
    throw e;
  }
  return Response.json({ ok: true }, { status: 201 });
});
