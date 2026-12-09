import { z } from "zod";
import { q } from "@/lib/db";
import { authed, notFound } from "@/lib/http";
import { publicTopics } from "@/lib/rag";
import { isStub, topicStats } from "@/lib/feed";
import { goalDeepDives } from "@/lib/deepdive";
import { deleteGoal } from "@/lib/storage";
import type { FeedCandidate, StoredTopic } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const [goal] = await q<{ topics: StoredTopic[] | null; isJob: boolean }>(
    `SELECT id, title, level, minutes_per_day AS "minutesPerDay", formats, topics, created_at AS "createdAt", context IS NOT NULL AS "isJob", kind
       FROM goals WHERE id = $1 AND user_id = $2`,
    [id, user.id],
  );
  if (!goal) return notFound();
  goal.topics = publicTopics(goal.topics ?? []);
  const [runs, [rest], cards, topicStatsRows, deepdives] = await Promise.all([
    q(
      `SELECT id, goal_id, status, mode, items_added, items_linked, llm_calls, input_tokens, output_tokens, error, created_at,
              started_at, finished_at, trace, progress
         FROM research_runs WHERE goal_id = $1 ORDER BY created_at DESC LIMIT 5`,
      [id],
    ),
    q<{ quizzes: number; viewed: number }>(
      `SELECT (SELECT count(*)::int FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id JOIN content_items ci ON ci.id = qq.item_id
                WHERE gi.goal_id = $1 AND ci.hidden_at IS NULL) AS quizzes,
              (SELECT count(DISTINCT item_id)::int FROM interactions WHERE goal_id = $1 AND user_id = $2 AND kind = 'view') AS viewed`,
      [id, user.id],
    ),
    // Cards the feed can show: not hidden, not a stub (the feed's topic/role gates are not re-run here).
    q<Pick<FeedCandidate, "type" | "title" | "summary" | "about" | "learn" | "keyPoints">>(
      `SELECT ci.type, ci.title, ci.summary, ci.about, ci.learn, ci.key_points AS "keyPoints"
         FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1 AND ci.hidden_at IS NULL`,
      [id],
    ),
    topicStats(id, goal.topics ?? []),
    goalDeepDives(id),
  ]);
  const counts = { items: cards.filter((c) => !isStub(c)).length, ...rest };
  // ready: enough linked items to start learning now, even while research is still running (library links commit first).
  return Response.json({
    goal, isJob: goal.isJob, runs, counts, ready: counts.items >= 5, topicStats: topicStatsRows, deepdives,
  });
});

/** Delete the goal and everything only it used. No body needed (DELETE is CORS-preflighted, so no CSRF check). */
export const DELETE = authed(async (user, _req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!z.guid().safeParse(id).success) return notFound();
  const freed = await deleteGoal(user.id, id);
  return freed ? Response.json({ ok: true, freed }) : notFound();
});
