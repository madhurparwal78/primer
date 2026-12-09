import { z } from "zod";
import { apiError, authed, notFound } from "@/lib/http";
import { checksForPlatform, isPlatform } from "@/lib/platform-profiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deterministic profile checks (no LLM): {score, items, searchKeywords, consistency}. `?goalId=` uses that job goal's text. */
export const GET = authed(async (user, req, { params }: { params: Promise<{ platform: string }> }) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const goalId = new URL(req.url).searchParams.get("goalId");
  if (goalId && !z.guid().safeParse(goalId).success) return apiError("invalid_goal_id", 400, "Pick one of your goals.");
  const r = await checksForPlatform(user.id, platform, goalId);
  if (r === "no_goal") return notFound();
  return Response.json(r);
});
