import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { isPlatform } from "@/lib/platform-profiles";
import type { PlatformProfile } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** {status, error?, draft?, warnings}. The draft becomes the profile only via PUT /api/platform-profiles/[platform] after review. */
export const GET = authed(async (user, _req, { params }: { params: Promise<{ platform: string; id: string }> }) => {
  const { platform, id } = await params;
  if (!isPlatform(platform) || !z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ status: string; error: string | null; draft: PlatformProfile | null; warnings: string[] }>(
    `SELECT status, error, draft, warnings FROM platform_profile_imports WHERE id = $1 AND user_id = $2 AND platform = $3`, [id, user.id, platform]);
  if (!row) return notFound();
  const ready = row.status === "ready";
  return Response.json({ status: row.status, ...(row.error ? { error: row.error } : {}), ...(ready && row.draft ? { draft: row.draft } : {}), warnings: ready ? row.warnings : [] });
});
