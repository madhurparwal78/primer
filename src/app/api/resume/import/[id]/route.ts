import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import type { Resume } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** {status, error?, draft?, warnings?}. The draft is saved as the master only via PUT /api/resume after review. */
export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ status: string; error: string | null; draft: Resume | null; warnings: string[] }>(
    `SELECT status, error, draft, warnings FROM resume_imports WHERE id = $1 AND user_id = $2`, [id, user.id]);
  if (!row) return notFound();
  return Response.json({
    status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.draft ? { draft: row.draft, warnings: row.warnings } : {}),
  });
});
