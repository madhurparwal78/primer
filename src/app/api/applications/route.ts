import { z } from "zod";
import { q } from "@/lib/db";
import { authed, readJson } from "@/lib/http";
import { APP_COLS, ApplicationBody, APP_FIELDS, refsOwned } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user) => {
  const applications = await q(`SELECT ${APP_COLS} FROM applications WHERE user_id = $1 ORDER BY updated_at DESC`, [user.id]);
  return Response.json({ applications });
});

const Body = ApplicationBody.extend({ company: z.string().trim().min(1).max(160), role: z.string().trim().min(1).max(160) });

export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, APP_FIELDS);
  if ("response" in body) return body.response;
  const b = body.data;
  const bad = await refsOwned(user.id, b);
  if (bad) return bad;
  const [application] = await q(
    `INSERT INTO applications (user_id, company, role, url, status, notes, goal_id, resume_version_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${APP_COLS}`,
    [user.id, b.company, b.role, b.url ?? null, b.status ?? "saved", b.notes ?? "", b.goalId ?? null, b.resumeVersionId ?? null],
  );
  return Response.json({ application }, { status: 201 });
});
