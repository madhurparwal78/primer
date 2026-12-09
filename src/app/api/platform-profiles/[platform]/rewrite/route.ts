import { z } from "zod";
import { q } from "@/lib/db";
import { config } from "@/lib/config";
import { apiError, authed, notFound, readJson } from "@/lib/http";
import { getProfile } from "@/lib/profile";
import { getResume } from "@/lib/resume";
import { getPlatformProfile, isPlatform, requestRewrite } from "@/lib/platform-profiles";
import type { PlatformRewrite } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ platform: string }> };
const Body = z.object({ goalId: z.guid().optional() });

/** Queue grounded rewrite suggestions for the saved profile (PROFILE_REWRITE_DAILY_CAP per user). 202 {id}. */
export const POST = authed(async (user, req, { params }: Ctx) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const body = await readJson(req, Body, { goalId: "Pick one of your goals." });
  if ("response" in body) return body.response;
  const goalId = body.data.goalId ?? null;
  let jobText: string | null = null;
  if (goalId) {
    const [g] = await q<{ context: string | null }>(`SELECT context FROM goals WHERE id = $1 AND user_id = $2`, [goalId, user.id]);
    if (!g) return notFound();
    jobText = g.context?.trim() || null;
  }
  const [{ resume }, profile, career] = await Promise.all([getResume(user.id), getPlatformProfile(user.id, platform), getProfile(user.id)]);
  if (!resume) return apiError("no_resume", 404, "Add your resume first: suggestions only use facts from it.");
  if (!profile) return apiError("no_profile", 404, "Save or import your profile first.");
  const r = await requestRewrite(user.id, platform, goalId, { platform, profile, resume, jobText, roleTitle: career?.roleTitle || null });
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can ask for suggestions up to ${config.PROFILE_REWRITE_DAILY_CAP} times a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

/** {status, error?, result?} of `?id=` or, without it, the newest rewrite for this platform ({status: null} if none). */
export const GET = authed(async (user, req, { params }: Ctx) => {
  const { platform } = await params;
  if (!isPlatform(platform)) return notFound();
  const id = new URL(req.url).searchParams.get("id");
  if (id && !z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ id: string; status: string; error: string | null; result: PlatformRewrite | null }>(
    `SELECT id, status, error, result FROM platform_profile_rewrites WHERE user_id = $1 AND platform = $2 AND ($3::uuid IS NULL OR id = $3)
      ORDER BY created_at DESC LIMIT 1`, [user.id, platform, id]);
  if (!row) return id ? notFound() : Response.json({ status: null });
  return Response.json({ id: row.id, status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.result ? { result: row.result } : {}) });
});
