import { z } from "zod";
import { q, LOCAL_USER, toVec } from "@/lib/db";
import { embed } from "@/lib/embed";
import { requestResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ContentTypeEnum = z.enum(["paper", "video", "article", "news", "resource"]);
const Body = z.object({
  title: z.string().trim().min(3).max(200),
  level: z.enum(["beginner", "intermediate", "advanced"]),
  minutesPerDay: z.number().int().min(5).max(240),
  formats: z.array(ContentTypeEnum).max(5),
  autoResearch: z.boolean().default(true),
});

export async function GET() {
  const goals = await q(
    `SELECT g.id, g.title, g.level, g.minutes_per_day AS "minutesPerDay", g.formats, g.created_at AS "createdAt",
            (SELECT count(*)::int FROM goal_items gi WHERE gi.goal_id = g.id) AS "itemCount",
            (SELECT r.status FROM research_runs r WHERE r.goal_id = g.id ORDER BY r.created_at DESC LIMIT 1) AS "lastRunStatus"
       FROM goals g WHERE g.user_id = $1 ORDER BY g.created_at DESC`,
    [LOCAL_USER],
  );
  return Response.json({ goals });
}

export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "expected application/json" }, { status: 415 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  const { title, level, minutesPerDay, formats, autoResearch } = parsed.data;
  const [vec] = await embed([`${title} ${level}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, formats, embedding)
     VALUES ($1, $2, $3, $4, $5, $6::vector) RETURNING id`,
    [LOCAL_USER, title, level, minutesPerDay, formats, toVec(vec)],
  );
  if (!autoResearch) return Response.json({ id: row.id, runId: null }, { status: 201 });
  // The goal exists either way; a refused/failed enqueue is reported, not fatal.
  try {
    const r = await requestResearch(row.id);
    return Response.json("runId" in r ? { id: row.id, runId: r.runId } : { id: row.id, runId: null, researchError: r.error }, { status: 201 });
  } catch (e) {
    return Response.json({ id: row.id, runId: null, researchError: e instanceof Error ? e.message : String(e) }, { status: 201 });
  }
}
