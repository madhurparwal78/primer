import { deleteUserAi, saveUserAi, UserAiInput, userAiView } from "@/lib/ai-settings";
import { apiError, authed, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAVE_ERRORS = {
  key_required: "Add your API key for this provider.",
  secret_missing: "The server can't store API keys yet (its BETTER_AUTH_SECRET isn't set). Ask the owner.",
};
const verifiedOnly = () => apiError("verified_account", 403, "Your account uses the owner's AI engine, so there's nothing to set up.");

/** Any signed-in user: {verified, own: {endpoint, model, apiKey: "set"} | null, endpoints: [{id, label}]}. The key never leaves the server. */
export const GET = authed(async (user) => Response.json(await userAiView(user.id)));

/** Unverified users: {endpoint, model, apiKey?} (omitted apiKey keeps the stored one for the same endpoint). */
export const PUT = authed(async (user, req) => {
  if (user.verified) return verifiedOnly();
  const body = await readJson(req, UserAiInput, { model: "Use the provider's model id (letters, digits and . : / @ + - only).", endpoint: "Pick one of the listed providers." });
  if ("response" in body) return body.response;
  const r = await saveUserAi(user.id, body.data);
  if (r !== "ok") return apiError(r, 400, SAVE_ERRORS[r]);
  return Response.json(await userAiView(user.id));
});

/** Remove your engine and its stored key. */
export const DELETE = authed(async (user) => {
  await deleteUserAi(user.id);
  return Response.json(await userAiView(user.id));
});
