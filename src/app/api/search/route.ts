import { z } from "zod";
import { hybridSearch } from "@/lib/search";
import { authed, invalid, notFound, ownsGoal } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ q: z.string().trim().min(1).max(200), goalId: z.string().optional() });

export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse({ q: sp.get("q") ?? "", goalId: sp.get("goalId") || undefined });
  if (!parsed.success) return invalid(parsed.error, { q: "Type something to search for (up to 200 characters)." });
  // goalId: one of the caller's goals; none: the shared corpus.
  if (parsed.data.goalId && (!z.guid().safeParse(parsed.data.goalId).success || !(await ownsGoal(user.id, parsed.data.goalId)))) return notFound();
  return Response.json({ items: await hybridSearch(parsed.data.goalId ?? null, parsed.data.q) });
});
