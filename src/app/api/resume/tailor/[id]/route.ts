import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import type { TailorResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ status: string; error: string | null; result: TailorResult | null }>(
    `SELECT status, error, result FROM tailor_jobs WHERE id = $1 AND user_id = $2`, [id, user.id]);
  if (!row) return notFound();
  return Response.json({ status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.result ? { result: row.result } : {}) });
});
