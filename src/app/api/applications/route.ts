import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, readJson } from "@/lib/http";
import { APP_COLS, ApplicationBody, APP_FIELDS, logEvents, refsOwned, statusFilter } from "@/lib/applications";
import { pool } from "@/lib/db";
import type { JobApplication } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?status=applied | saved,applied | active (saved + applied + interviewing); none = all. */
export const GET = authed(async (user, req) => {
  const f = statusFilter(new URL(req.url).searchParams.get("status"));
  if (!f) return apiError("invalid_status", 400, "Filter by saved, applied, interviewing, offer, rejected or active.");
  const applications = await q(`SELECT ${APP_COLS} FROM applications WHERE user_id = $1 AND ($2::text[] IS NULL OR status = ANY($2)) ORDER BY updated_at DESC`,
    [user.id, f === "all" ? null : f]);
  return Response.json({ applications });
});

const Body = ApplicationBody.extend({ company: z.string().trim().min(1).max(160), role: z.string().trim().min(1).max(160) });

export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, APP_FIELDS);
  if ("response" in body) return body.response;
  const b = body.data;
  const bad = await refsOwned(user.id, b);
  if (bad) return bad;
  const [application] = await q<JobApplication>(
    `INSERT INTO applications (user_id, company, role, url, status, notes, goal_id, resume_version_id, interview_at, applied_at, follow_up_at)
     VALUES ($1, $2, $3, $4, $5::text, $6, $7, $8, $9, CASE WHEN $5 = 'applied' THEN now() END,
             coalesce($10, CASE WHEN $5 = 'applied' THEN now() + interval '7 days' END)) RETURNING ${APP_COLS}`,
    [user.id, b.company, b.role, b.url ?? null, b.status ?? (b.interviewAt ? "interviewing" : "saved"), b.notes ?? "", b.goalId ?? null, b.resumeVersionId ?? null, b.interviewAt ?? null, b.followUpAt ?? null],
  );
  await logEvents(pool, application.id, [
    { kind: "created", to: application.status },
    ...(b.interviewAt ? [{ kind: "interview_scheduled" as const, note: new Date(b.interviewAt).toISOString() }] : []),
  ]);
  return Response.json({ application }, { status: 201 });
});
