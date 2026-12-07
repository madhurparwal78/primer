import { z } from "zod";
import { q, toVec } from "@/lib/db";
import { goalLimit } from "@/lib/goals";
import { embed } from "@/lib/embed";
import { authed, readJson } from "@/lib/http";
import { startResearch } from "@/lib/research/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ContentTypeEnum = z.enum(["paper", "video", "article", "news", "resource", "practice"]);
const Body = z.object({
  title: z.string().trim().min(3).max(200),
  level: z.enum(["beginner", "intermediate", "advanced"]),
  minutesPerDay: z.number().int().min(5).max(240).default(20),
  formats: z.array(ContentTypeEnum).max(ContentTypeEnum.options.length).default(() => [...ContentTypeEnum.options]),
  autoResearch: z.boolean().default(true),
});
export const GOAL_FIELDS = {
  title: "Describe what you want to learn in 3 to 200 characters.",
  level: "Pick a level: beginner, intermediate or advanced.",
  minutesPerDay: "Pick between 5 and 240 minutes.",
  formats: "Pick from the listed kinds of content.",
};

export const GET = authed(async (user) => {
  const goals = await q(
    `SELECT g.id, g.title, g.level, g.minutes_per_day AS "minutesPerDay", g.formats, g.created_at AS "createdAt", g.context IS NOT NULL AS "isJob", g.kind,
            (SELECT count(*)::int FROM goal_items gi WHERE gi.goal_id = g.id) AS "itemCount",
            (SELECT r.status FROM research_runs r WHERE r.goal_id = g.id ORDER BY r.created_at DESC LIMIT 1) AS "lastRunStatus"
       FROM goals g WHERE g.user_id = $1 ORDER BY g.created_at DESC`,
    [user.id],
  );
  return Response.json({ goals });
});

export const POST = authed(async (user, req) => {
  const body = await readJson(req, Body, GOAL_FIELDS);
  if ("response" in body) return body.response;
  const limited = await goalLimit(user.id);
  if (limited) return limited;
  const { title, level, minutesPerDay, formats, autoResearch } = body.data;
  const [vec] = await embed([`${title} ${level}`]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level, minutes_per_day, formats, embedding)
     VALUES ($1, $2, $3, $4, $5, $6::vector) RETURNING id`,
    [user.id, title, level, minutesPerDay, formats, toVec(vec)],
  );
  return Response.json({ id: row.id, ...(autoResearch ? await startResearch(row.id) : { runId: null }) }, { status: 201 });
});
