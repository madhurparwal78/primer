import { AiInput, aiStatus, requestProbe, resetAi, saveAi } from "@/lib/ai-settings";
import { apiError, authed, ownerOnly, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAVE_ERRORS = {
  model_required: "Choose a model for this provider.",
  base_url_required: "Add the provider's base URL.",
  secret_missing: "Set BETTER_AUTH_SECRET on the server before saving an API key.",
  base_url_unused: "This provider doesn't use a base URL: leave it empty.",
  base_url_insecure: "Use an https:// base URL (http:// is allowed only for Ollama and for a local server on localhost).",
  base_url_blocked: "That address can't be used as a base URL (link-local, metadata or unspecified address, or not http/https).",
};

/** Owner only (also asks workers to re-probe): {current (key shown as set/not set), available: [{id, label, ready, reason}], presets, workers}. */
export const GET = authed(async (user) => {
  if (user.role !== "owner") return ownerOnly();
  await requestProbe(); // workers re-check CLIs/Ollama on their next beat (<= 1 min), at most once a minute
  return Response.json(await aiStatus());
});

/** Owner only: {provider, model?, baseUrl?, apiKey?}. Omitted apiKey keeps the stored one while provider + base URL stay the same. */
export const PUT = authed(async (user, req) => {
  if (user.role !== "owner") return ownerOnly();
  const body = await readJson(req, AiInput, { baseUrl: "The base URL must start with http:// or https://.", model: "Use the provider's model id (letters, digits and . : / @ + - only)." });
  if ("response" in body) return body.response;
  const r = await saveAi(body.data);
  if (r !== "ok") return apiError(r, 400, SAVE_ERRORS[r]);
  return Response.json((await aiStatus()).current);
});

/** Owner only: drop the app setting (and its stored key); .env decides again. Returns the now-current engine. */
export const DELETE = authed(async (user) => {
  if (user.role !== "owner") return ownerOnly();
  await resetAi();
  return Response.json((await aiStatus()).current);
});
