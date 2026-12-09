import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound, ownerOnly } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner only: {status, provider, model, latencyMs?, error?} (error is redacted at write time). */
export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  if (user.role !== "owner") return ownerOnly();
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ status: string; provider: string; model: string | null; latency_ms: number | null; error: string | null }>(
    `SELECT status, provider, model, latency_ms, error FROM ai_tests WHERE id = $1`, [id]);
  if (!row) return notFound();
  return Response.json({
    status: row.status, provider: row.provider, model: row.model,
    ...(row.latency_ms != null ? { latencyMs: row.latency_ms } : {}), ...(row.error ? { error: row.error } : {}),
  });
});
