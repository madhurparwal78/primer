import { q } from "@/lib/db";
import { getBoss, REAP_STALE_JOBS_SQL, REAP_STALE_RUNS_SQL } from "@/lib/research/enqueue";
import { runResearch } from "@/lib/research/pipeline";
import { syncCurated } from "@/lib/research/curated-sync";
import { renderAnimation, requeueStaleVideos, writeAnimation } from "@/lib/animate";
import { config } from "@/lib/config";
import { runDeepDive } from "@/lib/research/deepdive-job";
import { collectGarbage, sweepMedia } from "@/lib/storage";
import { embed } from "@/lib/embed";
import { rerankScores } from "@/lib/rerank";
import { runTailor } from "@/lib/tailor";
import { runImport } from "@/lib/resume-import";
import { dailyJobSearches, runJobSearch } from "@/lib/jobsearch/search";
import { runApplyPrep } from "@/lib/jobsearch/prep";
import { runQuestionGen } from "@/lib/question-gen";
import { runStoryDraft } from "@/lib/stories";
import { runMockScore } from "@/lib/mock";
import { runBrief } from "@/lib/brief";

const boss = await getBoss();
// WORKER_ROLE: render = only the sidecar queue (no LLM, no research; e.g. in Docker next to the animator); llm = everything
// else (e.g. on the host where the Codex/Claude CLI logins live); all = both.
const role = config.WORKER_ROLE;
const reap = async (startup = false) => {
  await q(REAP_STALE_RUNS_SQL);
  for (const sql of REAP_STALE_JOBS_SQL) await q(sql);
  console.log(`[worker] requeued ${await requeueStaleVideos(startup && role !== "llm")} stale video job(s)`);
};
await reap(true);
if (role !== "llm") await boss.work<{ animationId: string }>("render", async ([job]) => renderAnimation(job.data.animationId));
if (role !== "render") {
  await boss.createQueue("curated-sync");
  await boss.createQueue("youtube-purge");
  await boss.work<{ runId: string }>("research", async ([job]) => runResearch(job.data.runId));
  await boss.work<{ animationId: string }>("animate", async ([job]) => writeAnimation(job.data.animationId));
  await boss.work<{ itemId: string }>("deepdive", async ([job]) => runDeepDive(job.data.itemId));
  await boss.work<{ id: string }>("tailor", async ([job]) => runTailor(job.data.id));
  await boss.work<{ id: string }>("resume-import", async ([job]) => runImport(job.data.id));
  await boss.work<{ id: string }>("job-search", async ([job]) => runJobSearch(job.data.id));
  await boss.work<{ id: string }>("apply-prep", async ([job]) => runApplyPrep(job.data.id));
  await boss.work<{ id: string }>("question-gen", async ([job]) => runQuestionGen(job.data.id));
  for (const name of ["story-draft", "mock-score", "company-brief"]) await boss.createQueue(name, { notify: true });
  await boss.work<{ id: string }>("story-draft", async ([job]) => runStoryDraft(job.data.id));
  await boss.work<{ id: string }>("mock-score", async ([job]) => runMockScore(job.data.id));
  await boss.work<{ id: string }>("company-brief", async ([job]) => runBrief(job.data.id));
  await boss.createQueue("job-search-daily");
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

  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM content_items WHERE curated`);
  if (n === 0) console.log(`[worker] initial curated sync added ${await syncCurated()} items`);
}
console.log(`[worker] ready (role: ${role})`);
// Load the embedding + rerank models now, not on the first research run / "Go deeper" click (no-ops with fake embeddings).
if (role !== "render") embed(["warm up"]).then(() => rerankScores("warm up", ["warm up"])).catch((e) => console.warn("[worker] model warm-up failed:", e));
