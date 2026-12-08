import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { APP_COLS } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The user says they applied (on the employer's site): status applied + appliedAt. Sends nothing anywhere. */
export const POST = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [application] = await q(
    `UPDATE applications SET status = 'applied', applied_at = coalesce(applied_at, now()), updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING ${APP_COLS}`, [id, user.id]);
  if (!application) return notFound();
  await q(`UPDATE job_matches SET status = 'applied' WHERE application_id = $1 AND user_id = $2`, [id, user.id]);
  return Response.json({ application });
});
