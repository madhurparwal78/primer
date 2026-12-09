import { z } from "zod";
import { apiError, authed, invalid } from "@/lib/http";
import { userRoadmap } from "@/lib/roadmap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ goalId: z.string().uuid().optional(), weeks: z.coerce.number().int().min(1).max(52).optional() });

/** Week-by-week plan from the profile (targetDate, weeklyHours), the blueprint, the goal's weakest topics and skill gaps. No LLM. */
export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse(Object.fromEntries(["goalId", "weeks"].flatMap((k) => (sp.get(k) ? [[k, sp.get(k)]] : []))));
  if (!parsed.success) return invalid(parsed.error);
  const plan = await userRoadmap(user.id, parsed.data);
  if (plan === "no_goal") return apiError("not_found", 404);
  if (!plan) return apiError("no_profile", 404, "Set your target role, level and region first.");
  return Response.json(plan);
});
