import type { z } from "zod";
import { q } from "@/lib/db";
import { currentUser, type SessionUser } from "@/lib/session";
import { AiPaused, OwnAiRequired } from "@/lib/ai-settings";

/**
 * API errors are for learners: {error: one plain sentence, code: stable snake_case for the UI}. Technical detail
 * (zod issues, stack traces) goes to the server log only.
 */
const MESSAGES: Record<string, string> = {
  not_found: "We couldn't find that. It may have been removed.",
  json_required: "Something went wrong sending that. Please try again.",
  invalid_input: "Some of that doesn't look right. Please check it and try again.",
  server_error: "Something went wrong on our side. Please try again in a moment.",
};

export const apiError = (code: string, status: number, error = MESSAGES[code] ?? MESSAGES.server_error) =>
  Response.json({ error, code }, { status });
export const notFound = () => apiError("not_found", 404);

/**
 * Parse a JSON body with a zod schema. On failure the first problem field picks a friendly sentence from `fields`
 * (code `invalid_<field>`), else a generic one.
 */
export async function readJson<T>(req: Request, schema: z.ZodType<T>, fields: Record<string, string> = {}): Promise<{ data: T } | { response: Response }> {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return { response: apiError("json_required", 415) };
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (parsed.success) return { data: parsed.data };
  return { response: invalid(parsed.error, fields) };
}

export function invalid(error: z.ZodError, fields: Record<string, string> = {}): Response {
  const field = String(error.issues[0]?.path[0] ?? "");
  const code = field ? `invalid_${field.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()}` : "invalid_input";
  return apiError(code, 400, fields[field] ?? MESSAGES.invalid_input);
}

/** Wrap a route handler: unexpected exceptions become a friendly 500 (details logged), never an HTML error page. */
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response>): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      // An unverified user without their own engine asked for AI work (jobs, research, deep dives check it).
      if (e instanceof OwnAiRequired) return apiError("own_ai_required", 403, e.message);
      if (e instanceof AiPaused) return apiError("ai_paused", 503, e.message);
      console.error("[api]", e);
      return apiError("server_error", 500);
    }
  };
}

/** route() + a signed-in user: no session → 401 {error: "Please sign in.", code: "unauthenticated"}. */
export function authed<C = unknown>(
  fn: (user: SessionUser, req: Request, ctx: C) => Promise<Response>,
): (req: Request, ...ctx: unknown extends C ? [ctx?: C] : [ctx: C]) => Promise<Response> {
  return route(async (req: Request, ...rest: unknown[]) => {
    const user = await currentUser(req);
    if (!user) return apiError("unauthenticated", 401, "Please sign in.");
    return fn(user, req, rest[0] as C);
  });
}

export const ownerOnly = () => apiError("owner_only", 403, "Only the owner of this Primer can do that.");

/** The goal exists and belongs to this user. */
export const ownsGoal = async (userId: string, goalId: string) =>
  (await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId])).length > 0;
