import { z } from "zod";
import { getBoard } from "@/lib/board";
import { authed, invalid } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ filter: z.enum(["all", "saved", "liked", "notes"]).default("all"), goalId: z.guid().optional() });

/** The caller's Board: {entries, liked}. liked is filled only for filter=liked, entries for every other filter. */
export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse({ filter: sp.get("filter") || undefined, goalId: sp.get("goalId") || undefined });
  if (!parsed.success) return invalid(parsed.error);
  return Response.json(await getBoard(user.id, parsed.data.filter, parsed.data.goalId ?? null));
});
