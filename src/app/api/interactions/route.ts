import { z } from "zod";
import { q, LOCAL_USER } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  goalId: z.guid(),
  itemId: z.guid(),
  kind: z.enum(["view", "like", "save", "skip", "complete", "report", "got_it", "not_yet"]),
  dwellMs: z.number().int().min(0).max(86_400_000).optional(),
});

export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  const { goalId, itemId, kind, dwellMs } = parsed.data;
  try {
    await q(
      `INSERT INTO interactions (user_id, goal_id, item_id, kind, dwell_ms) VALUES ($1, $2, $3, $4, $5)`,
      [LOCAL_USER, goalId, itemId, kind, dwellMs ?? null],
    );
  } catch (e) {
    if ((e as { code?: string }).code === "23503") return Response.json({ error: "goal or item not found" }, { status: 404 });
    throw e;
  }
  return Response.json({ ok: true }, { status: 201 });
}
