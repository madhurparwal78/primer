import { z } from "zod";
import { REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import { apiError, authed } from "@/lib/http";
import { rankPlatforms } from "@/lib/platforms";
import { getProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ roleFamily: z.enum(ROLE_FAMILIES).optional(), region: z.enum(REGIONS).optional() });

/**
 * {platforms: [{id, name, url, category, whyItMatters, relevance}]}, core first. `?roleFamily=&region=` override the
 * caller's career profile; without either, every platform is ranked at its best relevance. Campus boards are optional past
 * fresher level, freelance marketplaces unless the target title says freelance/contract; ties go by category.
 */
export const GET = authed(async (user, req) => {
  const sp = new URL(req.url).searchParams;
  const query = Query.safeParse({ roleFamily: sp.get("roleFamily") || undefined, region: sp.get("region") || undefined });
  if (!query.success) return apiError("invalid_query", 400, "Pick a role family and region from the list.");
  const career = await getProfile(user.id);
  return Response.json({ platforms: rankPlatforms({ roleFamily: query.data.roleFamily ?? career?.roleFamily, region: query.data.region ?? career?.region, level: career?.level, roleTitle: career?.roleTitle }) });
});
