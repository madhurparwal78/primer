import { requestAiTest } from "@/lib/ai-settings";
import { apiError, authed, ownerOnly } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Queue one tiny structured call on a worker → 202 {id}; poll /api/ai/test/[id]. The owner tests the owner's engine; an
 * unverified user tests their own (403 own_ai_required without one).
 */
export const POST = authed(async (user) => {
  if (user.role !== "owner" && user.verified) return ownerOnly();
  const r = await requestAiTest(user.role === "owner" ? undefined : user.id);
  if (r === "rate_limited") return apiError("rate_limited", 429, "Too many tests this hour. Try again later.");
  return Response.json(r, { status: 202 });
});
