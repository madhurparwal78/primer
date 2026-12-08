import { z } from "zod";
import { pool } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { changeStatus } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The user says they applied (on the employer's site): status applied + appliedAt + a follow-up in 7 days. Sends nothing anywhere. */
export const POST = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const application = await changeStatus(c, user.id, id, "applied");
    if (application) await c.query(`UPDATE job_matches SET status = 'applied' WHERE application_id = $1 AND user_id = $2`, [id, user.id]);
    await c.query("COMMIT");
    return application ? Response.json({ application }) : notFound();
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
});
