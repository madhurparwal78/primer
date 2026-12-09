import { z } from "zod";
import { CAREER_LEVELS, getBlueprint, REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import { getProfile } from "@/lib/profile";
import { apiError, authed, invalid } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ roleFamily: z.enum(ROLE_FAMILIES).optional(), level: z.enum(CAREER_LEVELS).optional(), region: z.enum(REGIONS).optional(), title: z.string().trim().max(200).optional() });

/** The caller's profile's blueprint; ?roleFamily&level&region override (all three = no profile needed); ?title (else the profile's target title) picks the ML engineer / data scientist variant. */
export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse(Object.fromEntries(["roleFamily", "level", "region", "title"].flatMap((k) => (sp.get(k) ? [[k, sp.get(k)]] : []))));
  if (!parsed.success) return invalid(parsed.error);
  const p = parsed.data;
  const profile = p.roleFamily && p.level && p.region ? null : await getProfile(user.id);
  const roleFamily = p.roleFamily ?? profile?.roleFamily, level = p.level ?? profile?.level, region = p.region ?? profile?.region;
  if (!roleFamily || !level || !region) return apiError("no_profile", 404, "Set your target role, level and region first.");
  return Response.json({ blueprint: getBlueprint(roleFamily, level, region, p.title, p.roleFamily ? null : profile?.roleTitle) });
});
