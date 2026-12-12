import { aiUser, currentAi } from "@/lib/ai-settings";
import { authed } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Any signed-in user: which engine answers for them ({provider, model, own}); no keys, base URLs or worker details. */
export const GET = authed(async (user) => {
  const ai = await aiUser.run(user.id, currentAi).catch(() => null); // unverified without an engine: provider null
  return Response.json({ provider: ai?.provider ?? null, model: ai?.model || null, own: ai?.source === "user" });
});
