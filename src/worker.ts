import "@/lib/env-clean";
import { q } from "@/lib/db";
import { getBoss, INTERACTIVE_QUEUES, REAP_STALE_DEEPDIVES_SQL, REAP_STALE_RUNS_SQL } from "@/lib/research/enqueue";
import { llmLane } from "@/lib/llm";
import { runResearch } from "@/lib/research/pipeline";
import { runInterviewQuestions } from "@/lib/research/questions-job";
import { syncCurated } from "@/lib/research/curated-sync";
import { renderAnimation, requeueStaleVideos, writeAnimation } from "@/lib/animate";
import { config } from "@/lib/config";
import { runDeepDive } from "@/lib/research/deepdive-job";
import { collectGarbage, sweepMedia } from "@/lib/storage";
import { embed } from "@/lib/embed";
import { rerankScores } from "@/lib/rerank";
import { dailyJobSearches } from "@/lib/jobsearch/search";
import { USER_JOBS } from "@/lib/user-jobs";
import { dailyTrends } from "@/lib/trends";
import { aiUser, publishHeartbeat, runAiTest } from "@/lib/ai-settings";

const boss = await getBoss();
// LLM calls run on the engine of the user the job is for (ai-settings currentAi); no user found → the owner's.
const asUser = async (sql: string, id: string, run: () => Promise<unknown>) => {
  const [r] = await q<{ u: string | null }>(sql, [id]);
  return r?.u ? aiUser.run(r.u, run) : run();
};
// WORKER_ROLE: render = only the sidecar queue (no LLM, no research; e.g. in Docker next to the animator); llm = everything
// else (e.g. on the host where the Codex/Claude CLI logins live); all = both.
const role = config.WORKER_ROLE;
const reap = async (startup = false) => {
  await q(REAP_STALE_RUNS_SQL);
  await q(REAP_STALE_DEEPDIVES_SQL);
  for (const j of USER_JOBS) await q(j.reapSql);
  console.log(`[worker] requeued ${await requeueStaleVideos(startup && role !== "llm")} stale video job(s)`);
};
await reap(true);
if (role !== "llm") await boss.work<{ animationId: string }>("render", async ([job]) => renderAnimation(job.data.animationId));
if (role !== "render") {
  // Interactive jobs (a user is waiting) get 2 workers each, and their LLM calls jump the background lane (llm.ts).
  const interactive = <T>(name: (typeof INTERACTIVE_QUEUES)[number], run: (data: T) => Promise<unknown>) =>
    boss.work<T>(name, { localConcurrency: 2 }, async ([job]) => llmLane.run("interactive", () => run(job.data)));
  await boss.work<{ runId: string }>("research", async ([job]) => asUser(
    `SELECT g.user_id AS u FROM research_runs r JOIN goals g ON g.id = r.goal_id WHERE r.id = $1`, job.data.runId, () => runResearch(job.data.runId)));
  await boss.work<{ animationId: string }>("animate", async ([job]) => asUser(
    `SELECT coalesce(a.ai_user, g.user_id) AS u FROM animations a LEFT JOIN goals g ON g.id = a.goal_id WHERE a.id = $1`, job.data.animationId,
    () => writeAnimation(job.data.animationId)));
  await boss.work<{ itemId: string }>("deepdive", async ([job]) => asUser(
    `SELECT ai_user AS u FROM deepdives WHERE item_id = $1`, job.data.itemId, () => runDeepDive(job.data.itemId)));
  await interactive<{ goalId: string }>("interview-questions", (d) => asUser(`SELECT user_id AS u FROM goals WHERE id = $1`, d.goalId,
    () => runInterviewQuestions(d.goalId)));
  for (const j of USER_JOBS) {
    if ((INTERACTIVE_QUEUES as readonly string[]).includes(j.queue)) await interactive<{ id: string }>(j.queue as (typeof INTERACTIVE_QUEUES)[number], (d) => j.process(d.id));
    else await boss.work<{ id: string }>(j.queue, async ([job]) => j.process(job.data.id));
  }
  await interactive<{ id: string }>("ai-test", (d) => runAiTest(d.id)); // owner's "Test connection"
  await boss.work("job-search-daily", async () => dailyJobSearches()); // reruns daily searches, purges 45-day-old listings
  await boss.work("curated-sync", async () => syncCurated());
  await boss.work("media-gc", async () => { await sweepMedia(); }); // the app's media mount is read-only
  // YouTube ToS: drop rows not refreshed within 30 days, and raw API responses past the 7-day cache TTL.
  await boss.work("youtube-purge", async () => {
    await q(`DELETE FROM content_items WHERE source IN ('youtube', 'youtube:explainer') AND fetched_at < now() - interval '30 days'`);
    await reap();
    console.log("[worker] gc", await collectGarbage()); // unlinked items, 7-day search cache, 90-day runs, orphaned MP4s
  });
  await boss.schedule("curated-sync", "0 3 * * 1");
  await boss.schedule("youtube-purge", "0 4 * * *");
  await boss.schedule("job-search-daily", "0 6 * * *");
  await boss.work("trends-daily", async () => dailyTrends()); // refreshes listings per active role, snapshots skills, warms news
  await boss.schedule("trends-daily", "0 7 * * *");

  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM content_items WHERE curated`);
  if (n === 0) console.log(`[worker] initial curated sync added ${await syncCurated()} items`);
}
console.log(`[worker] ready (role: ${role})`);
// Heartbeat every minute for the owner's AI settings page; capability probes (CLIs + logins, Ollama models) every 5 min or on request.
const beat = () => publishHeartbeat(role).catch((e) => console.warn("[worker] heartbeat failed:", e instanceof Error ? e.message : e));
void beat();
setInterval(beat, 60_000);
// Load the embedding + rerank models now, not on the first research run / "Go deeper" click (no-ops with fake embeddings).
if (role !== "render") embed(["warm up"]).then(() => rerankScores("warm up", ["warm up"])).catch((e) => console.warn("[worker] model warm-up failed:", e));
