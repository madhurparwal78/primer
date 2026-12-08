import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { EVENT_COLS } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The application's timeline, oldest first. */
export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  if (!(await q(`SELECT 1 FROM applications WHERE id = $1 AND user_id = $2`, [id, user.id])).length) return notFound();
  return Response.json({ events: await q(`SELECT ${EVENT_COLS} FROM application_events WHERE application_id = $1 ORDER BY at, application_events.id`, [id]) });
});
