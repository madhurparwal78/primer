import { requestAiTest } from "@/lib/ai-settings";
import { apiError, authed, ownerOnly } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner only: queue one tiny structured call through the current engine on a worker → 202 {id}; poll /api/ai/test/[id]. */
export const POST = authed(async (user) => {
  if (user.role !== "owner") return ownerOnly();
  const r = await requestAiTest();
  if (r === "rate_limited") return apiError("rate_limited", 429, "Too many tests this hour. Try again later.");
  return Response.json(r, { status: 202 });
});
