import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound, readJson } from "@/lib/http";
import { APP_COLS, ApplicationBody, APP_FIELDS, refsOwned } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const COLUMN = { company: "company", role: "role", url: "url", status: "status", notes: "notes", goalId: "goal_id", resumeVersionId: "resume_version_id" } as const;

/** Partial update; any status → any status. */
export const PATCH = authed(async (user, req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const body = await readJson(req, ApplicationBody, APP_FIELDS);
  if ("response" in body) return body.response;
  const bad = await refsOwned(user.id, body.data);
  if (bad) return bad;
  const set = (Object.keys(COLUMN) as (keyof typeof COLUMN)[]).filter((k) => body.data[k] !== undefined);
  const [application] = await q(
    `UPDATE applications SET ${set.map((k, i) => `${COLUMN[k]} = $${i + 3}`).concat("updated_at = now()").join(", ")}
      WHERE id = $1 AND user_id = $2 RETURNING ${APP_COLS}`,
    [id, user.id, ...set.map((k) => body.data[k])],
  );
  return application ? Response.json({ application }) : notFound();
});

export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const rows = await q(`DELETE FROM applications WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, user.id]);
  return rows.length ? Response.json({ ok: true }) : notFound();
});
