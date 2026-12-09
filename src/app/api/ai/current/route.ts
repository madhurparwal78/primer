import { currentAi } from "@/lib/ai-settings";
import { authed } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Any signed-in user: which engine answers ({provider, model}); no keys, base URLs or worker details. */
export const GET = authed(async () => {
  const ai = await currentAi();
  return Response.json({ provider: ai.provider, model: ai.model || null });
});
