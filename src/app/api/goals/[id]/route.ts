import { z } from "zod";
import { q, LOCAL_USER } from "@/lib/db";
import { publicTopics } from "@/lib/rag";
import { topicStats } from "@/lib/feed";
import type { StoredTopic } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return Response.json({ error: "not found" }, { status: 404 });
  const [goal] = await q<{ topics: StoredTopic[] | null }>(
    `SELECT id, title, level, minutes_per_day AS "minutesPerDay", formats, topics, created_at AS "createdAt"
       FROM goals WHERE id = $1 AND user_id = $2`,
    [id, LOCAL_USER],
  );
  if (!goal) return Response.json({ error: "not found" }, { status: 404 });
  goal.topics = publicTopics(goal.topics ?? []);
  const runs = await q(
    `SELECT * FROM research_runs WHERE goal_id = $1 ORDER BY created_at DESC LIMIT 5`,
    [id],
  );
  const [counts] = await q<{ items: number; quizzes: number; viewed: number }>(
    `SELECT (SELECT count(*)::int FROM goal_items WHERE goal_id = $1) AS items,
            (SELECT count(*)::int FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id WHERE gi.goal_id = $1) AS quizzes,
            (SELECT count(DISTINCT item_id)::int FROM interactions WHERE goal_id = $1 AND user_id = $2 AND kind = 'view') AS viewed`,
    [id, LOCAL_USER],
  );
  // ready: enough linked items to start learning now, even while research is still running (library links commit first).
  return Response.json({ goal, runs, counts, ready: counts.items >= 5, topicStats: await topicStats(id, goal.topics ?? []) });
}
