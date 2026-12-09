import { config } from "@/lib/config";
import { z } from "zod";
import { q } from "@/lib/db";
import { apiError, authed, notFound } from "@/lib/http";
import { getResume } from "@/lib/resume";
import { getBrief, requestBrief } from "@/lib/brief";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const owns = async (userId: string, id: string) =>
  z.guid().safeParse(id).success && (await q(`SELECT 1 FROM applications WHERE id = $1 AND user_id = $2`, [id, userId])).length > 0;

/** Queue the company brief + "tell me about yourself" + "why us" for this application. 202 {id}. */
export const POST = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!(await owns(user.id, id))) return notFound();
  const { resume } = await getResume(user.id);
  if (!resume) return apiError("no_resume", 404, "Add your resume first, then prepare the brief.");
  const r = await requestBrief(user.id, id, resume);
  if (r === "daily_limit") return apiError("daily_limit", 429, `You can prepare up to ${config.BRIEF_DAILY_CAP} company briefs a day. Try again tomorrow.`);
  return Response.json(r, { status: 202 });
});

export const GET = authed(async (user, _req, { params }: Ctx) => {
  const { id } = await params;
  if (!(await owns(user.id, id))) return notFound();
  return Response.json(await getBrief(user.id, id));
});
