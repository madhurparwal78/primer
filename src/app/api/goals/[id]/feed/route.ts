import { z } from "zod";
import { getFeed, feedReason } from "@/lib/feed";
import { authed, notFound, ownsGoal } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?topic=<name> one topic · ?fresh=1 last 30 days · ?review=1 already-seen items, weakest topics first. */
export const GET = authed(async (user, req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success || !(await ownsGoal(user.id, id))) return notFound();
  const sp = new URL(req.url).searchParams;
  const filter = { topic: sp.get("topic") ?? undefined, fresh: sp.get("fresh") === "1", review: sp.get("review") === "1" };
  const cards = await getFeed(id, Math.random, filter);
  const reason = cards.some((c) => c.kind === "item") ? undefined : await feedReason(user.id, id, filter);
  if (reason === "no_goal") return notFound();
  return Response.json({ cards, ...(reason ? { reason } : {}) });
});
