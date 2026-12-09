import { z } from "zod";
import { pool } from "@/lib/db";
import { authed, notFound, readJson } from "@/lib/http";
import { APP_COLS, ApplicationBody, APP_FIELDS, INTERVIEW_STATUS, logEvents, refsOwned, statusSet, type AppEvent } from "@/lib/applications";
import type { ApplicationStatus, JobApplication } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const COLUMN = {
  company: "company", role: "role", url: "url", notes: "notes", goalId: "goal_id", resumeVersionId: "resume_version_id",
  interviewAt: "interview_at", followUpAt: "follow_up_at",
} as const;
type Prev = { prevStatus: ApplicationStatus; prevNotes: string; prevInterview: Date | null };

/**
 * Partial update; any status → any status. Setting an interview date without a status moves saved/applied to
 * interviewing. Status/notes/interview changes are logged as events.
 */
export const PATCH = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, ApplicationBody, APP_FIELDS);
  if ("response" in body) return body.response;
  const b = body.data;
  const bad = await refsOwned(user.id, b);
  if (bad) return bad;
  const keys = (Object.keys(COLUMN) as (keyof typeof COLUMN)[]).filter((k) => b[k] !== undefined);
  const params_: unknown[] = [id, user.id, ...keys.map((k) => b[k])];
  const set = keys.map((k, i) => `${COLUMN[k]} = $${i + 3}`);
  if (b.status) {
    params_.push(b.status);
    set.push(statusSet(`$${params_.length}::text`, b.followUpAt === undefined));
  } else if (b.interviewAt) set.push(statusSet(INTERVIEW_STATUS, b.followUpAt === undefined));
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows: [row] } = await c.query<JobApplication & Prev>(
      `UPDATE applications SET ${[...set, "updated_at = now()"].join(", ")}
         FROM (SELECT id AS oid, status AS prev_status, notes AS prev_notes, interview_at AS prev_interview
                 FROM applications WHERE id = $1 AND user_id = $2 FOR UPDATE) o
        WHERE applications.id = o.oid
        RETURNING ${APP_COLS}, o.prev_status AS "prevStatus", o.prev_notes AS "prevNotes", o.prev_interview AS "prevInterview"`,
      params_,
    );
    if (!row) {
      await c.query("ROLLBACK");
      return notFound();
    }
    const { prevStatus, prevNotes, prevInterview, ...application } = row;
    const events: AppEvent[] = [];
    if (application.status !== prevStatus) events.push({ kind: "status", from: prevStatus, to: application.status });
    if (application.notes !== prevNotes) events.push({ kind: "note", note: application.notes });
    const at = application.interviewAt as unknown as Date | null;
    if (at && at.getTime() !== prevInterview?.getTime()) events.push({ kind: "interview_scheduled", note: at.toISOString() });
    await logEvents(c, id, events);
    await c.query("COMMIT");
    return Response.json({ application });
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
});

export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const { rowCount } = await pool.query(`DELETE FROM applications WHERE id = $1 AND user_id = $2`, [id, user.id]);
  return rowCount ? Response.json({ ok: true }) : notFound();
});
