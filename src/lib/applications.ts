import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { q } from "@/lib/db";
import { apiError } from "@/lib/http";
import type { ApplicationEventKind, ApplicationStatus, JobApplication } from "@/lib/types";

export const APP_COLS = `id, company, role, url, status, notes, goal_id AS "goalId", resume_version_id AS "resumeVersionId", updated_at AS "updatedAt",
  applied_at AS "appliedAt", listing_id AS "listingId", interview_at AS "interviewAt", follow_up_at AS "followUpAt"`;

/**
 * SET fragment moving status to the param `p`: becoming applied stamps applied_at (once) and a follow-up 7 days after
 * it; moving to any other status clears the follow-up; an unchanged status keeps it. `followUp: false` when the
 * caller sets follow_up_at itself. Right-hand column refs are the row's old values.
 */
export const statusSet = (p: string, followUp = true) =>
  `status = ${p}, applied_at = CASE WHEN ${p} = 'applied' THEN coalesce(applied_at, now()) ELSE applied_at END` +
  (followUp ? `, follow_up_at = CASE WHEN ${p} = status THEN follow_up_at WHEN ${p} = 'applied' THEN coalesce(applied_at, now()) + interval '7 days' ELSE NULL END` : "");

/** An interview date moves a saved/applied application to interviewing (a SQL status expression on the row's old values). */
export const INTERVIEW_STATUS = `(CASE WHEN status IN ('saved', 'applied') THEN 'interviewing' ELSE status END)`;

/** GET ?status= filter: one status, a comma list, or "active" (saved + applied + interviewing). null = invalid. */
export function statusFilter(v: string | null): ApplicationStatus[] | null | "all" {
  if (!v) return "all";
  const all: ApplicationStatus[] = ["saved", "applied", "interviewing", "offer", "rejected"];
  const out = v.split(",").map((x) => x.trim().toLowerCase()).flatMap((x) => (x === "active" ? ["saved", "applied", "interviewing"] : [x]));
  return out.every((x): x is ApplicationStatus => (all as string[]).includes(x)) ? [...new Set(out)] : null;
}

type Db = Pool | PoolClient;
export type AppEvent = { kind: ApplicationEventKind; from?: string | null; to?: string | null; note?: string | null };

export async function logEvents(db: Db, applicationId: string, events: AppEvent[]): Promise<void> {
  if (!events.length) return;
  await db.query(
    `INSERT INTO application_events (application_id, kind, from_status, to_status, note)
     SELECT $1, u.kind, u.from_status, u.to_status, u.note FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS u(kind, from_status, to_status, note)`,
    [applicationId, events.map((e) => e.kind), events.map((e) => e.from ?? null), events.map((e) => e.to ?? null), events.map((e) => e.note?.slice(0, 500) ?? null)],
  );
}

/** Set status (row-locked) and log a status event when it changed. null = not the caller's application. */
export async function changeStatus(db: Db, userId: string, id: string, status: ApplicationStatus) {
  const { rows: [row] } = await db.query<JobApplication & { prev: ApplicationStatus }>(
    `UPDATE applications SET ${statusSet("$3")}, updated_at = now()
       FROM (SELECT id AS oid, status AS prev FROM applications WHERE id = $1 AND user_id = $2 FOR UPDATE) o
      WHERE applications.id = o.oid RETURNING ${APP_COLS}, o.prev`, [id, userId, status]);
  if (!row) return null;
  const { prev, ...application } = row;
  if (prev !== status) await logEvents(db, id, [{ kind: "status", from: prev, to: status }]);
  return application as JobApplication;
}

export const EVENT_COLS = `id::text, kind, from_status AS "fromStatus", to_status AS "toStatus", note, at`;

const httpUrl = z.string().trim().max(500).refine((u) => /^https?:\/\/\S+$/i.test(u));
/** PATCH body (every field optional); POST requires company and role. */
export const ApplicationBody = z.object({
  company: z.string().trim().min(1).max(160).optional(),
  role: z.string().trim().min(1).max(160).optional(),
  url: httpUrl.nullable().optional(),
  status: z.enum(["saved", "applied", "interviewing", "offer", "rejected"]).optional(),
  notes: z.string().max(10_000).optional(),
  goalId: z.guid().nullable().optional(),
  resumeVersionId: z.guid().nullable().optional(),
  interviewAt: z.iso.datetime({ offset: true }).nullable().optional(),
  followUpAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export const APP_FIELDS = {
  company: "Add the company name (up to 160 characters).",
  role: "Add the role (up to 160 characters).",
  url: "The link must start with http:// or https://.",
  status: "Pick a status: saved, applied, interviewing, offer or rejected.",
  notes: "Notes can be up to 10,000 characters.",
  goalId: "Pick one of your goals.",
  resumeVersionId: "Pick one of your tailored resumes.",
  interviewAt: "Pick a date and time for the interview.",
  followUpAt: "Pick a date for the follow-up.",
};

/** goalId / resumeVersionId must be the caller's own: 400 otherwise, else null. */
export async function refsOwned(userId: string, b: { goalId?: string | null; resumeVersionId?: string | null }): Promise<Response | null> {
  if (b.goalId && !(await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [b.goalId, userId])).length) {
    return apiError("invalid_goal_id", 400, APP_FIELDS.goalId);
  }
  if (b.resumeVersionId && !(await q(`SELECT 1 FROM resume_versions WHERE id = $1 AND user_id = $2`, [b.resumeVersionId, userId])).length) {
    return apiError("invalid_resume_version_id", 400, APP_FIELDS.resumeVersionId);
  }
  return null;
}
