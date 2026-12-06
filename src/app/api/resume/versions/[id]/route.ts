import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import type { Resume } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [row] = await q<{ data: Resume }>(`SELECT data FROM resume_versions WHERE id = $1 AND user_id = $2`, [id, user.id]);
  return row ? Response.json({ resume: row.data }) : notFound();
});

export const DELETE = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const rows = await q(`DELETE FROM resume_versions WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, user.id]);
  return rows.length ? Response.json({ ok: true }) : notFound();
});
