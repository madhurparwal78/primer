import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The owner's tests (owner) or your own: {status, provider, model, latencyMs?, error?} (error is redacted at write time). */
export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ status: string; provider: string; model: string | null; latency_ms: number | null; error: string | null }>(
    `SELECT status, provider, model, latency_ms, error FROM ai_tests WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`,
    [id, user.role === "owner" ? null : user.id]);
  if (!row) return notFound();
  return Response.json({
    status: row.status, provider: row.provider, model: row.model,
    ...(row.latency_ms != null ? { latencyMs: row.latency_ms } : {}), ...(row.error ? { error: row.error } : {}),
  });
});
