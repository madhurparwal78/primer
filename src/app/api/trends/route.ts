import { z } from "zod";
import { REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import { getProfile } from "@/lib/profile";
import { apiError, authed, invalid } from "@/lib/http";
import { profileRole, roleTrends } from "@/lib/trends";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ roleFamily: z.enum(ROLE_FAMILIES).optional(), title: z.string().trim().max(200).optional(), region: z.enum(REGIONS).optional() });

/** Skill demand for the caller's target role (?roleFamily&title&region override the profile), with news. No LLM. */
export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse(Object.fromEntries(["roleFamily", "title", "region"].flatMap((k) => (sp.get(k) ? [[k, sp.get(k)]] : []))));
  if (!parsed.success) return invalid(parsed.error);
  const p = parsed.data;
  const profile = p.roleFamily && p.region ? null : await getProfile(user.id);
  const roleFamily = p.roleFamily ?? profile?.roleFamily, region = p.region ?? profile?.region;
  if (!roleFamily || !region) return apiError("no_profile", 404, "Set your target role and region first.");
  const role = profileRole({ roleFamily, region, roleTitle: p.title ?? (p.roleFamily ? "" : profile?.roleTitle ?? "") });
  if (!role) return apiError("no_title", 404, "Add a target job title to see skill trends for it.");
  return Response.json(await roleTrends(role));
});
