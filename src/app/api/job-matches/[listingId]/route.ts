import { z } from "zod";
import { pool } from "@/lib/db";
import { authed, notFound, readJson } from "@/lib/http";
import { changeStatus, logEvents } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ status: z.enum(["new", "saved", "dismissed", "applied"]) });

/**
 * Set a match's status. saved/applied add it to the job tracker (company, role, url, job text) once and return its
 * applicationId; applied also marks the application applied. Never contacts the employer.
 */
export const PATCH = authed(async (user, req, { params }: { params: Promise<{ listingId: string }> }) => {
  const { listingId } = await params;
  if (!z.guid().safeParse(listingId).success) return notFound();
  const body = await readJson(req, Body, { status: "Pick a status: new, saved, dismissed or applied." });
  if ("response" in body) return body.response;
  const { status } = body.data;
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows: [m] } = await c.query<{ application_id: string | null; title: string; company: string; url: string; text: string }>(
      `SELECT m.application_id, l.title, l.company, l.url,
              concat_ws(E'\n', l.title, l.company, l.location, l.description) AS text
         FROM job_matches m JOIN job_listings l ON l.id = m.listing_id
        WHERE m.user_id = $1 AND m.listing_id = $2 FOR UPDATE OF m`, [user.id, listingId]);
    if (!m) {
      await c.query("ROLLBACK");
      return notFound();
    }
    let applicationId = m.application_id;
    if (status === "saved" || status === "applied") {
      const applied = status === "applied";
      const exists = applicationId && (applied
        ? await changeStatus(c, user.id, applicationId, "applied")
        : (await c.query(`UPDATE applications SET updated_at = now() WHERE id = $1 AND user_id = $2`, [applicationId, user.id])).rowCount);
      if (!exists) {
        applicationId = (await c.query<{ id: string }>(
          `INSERT INTO applications (user_id, company, role, url, status, listing_id, job_text, applied_at, follow_up_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN now() END, CASE WHEN $8 THEN now() + interval '7 days' END) RETURNING id`,
          [user.id, m.company.slice(0, 160), m.title.slice(0, 160), m.url.slice(0, 500), applied ? "applied" : "saved", listingId, m.text.slice(0, 20_000), applied],
        )).rows[0].id;
        await logEvents(c, applicationId, [{ kind: "created", to: applied ? "applied" : "saved" }]);
      }
    }
    await c.query(`UPDATE job_matches SET status = $3, application_id = $4 WHERE user_id = $1 AND listing_id = $2`, [user.id, listingId, status, applicationId]);
    await c.query("COMMIT");
    return Response.json({ status, applicationId });
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
});
