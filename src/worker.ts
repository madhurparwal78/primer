import { q } from "@/lib/db";
import { getBoss, REAP_STALE_JOBS_SQL, REAP_STALE_RUNS_SQL } from "@/lib/research/enqueue";
import { runResearch } from "@/lib/research/pipeline";
import { syncCurated } from "@/lib/research/curated-sync";
import { renderAnimation } from "@/lib/animate";
import { runDeepDive } from "@/lib/research/deepdive-job";
import { collectGarbage, sweepMedia } from "@/lib/storage";
import { embed } from "@/lib/embed";
import { rerankScores } from "@/lib/rerank";
import { runTailor } from "@/lib/tailor";
import { runImport } from "@/lib/resume-import";

const boss = await getBoss();
const reap = async () => {
  await q(REAP_STALE_RUNS_SQL);
  for (const sql of REAP_STALE_JOBS_SQL) await q(sql);
};
await reap();
await boss.createQueue("curated-sync");
await boss.createQueue("youtube-purge");

await boss.work<{ runId: string }>("research", async ([job]) => runResearch(job.data.runId));
await boss.work<{ animationId: string }>("animate", async ([job]) => renderAnimation(job.data.animationId));
await boss.work<{ itemId: string }>("deepdive", async ([job]) => runDeepDive(job.data.itemId));
await boss.work<{ id: string }>("tailor", async ([job]) => runTailor(job.data.id));
await boss.work<{ id: string }>("resume-import", async ([job]) => runImport(job.data.id));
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

const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM content_items WHERE curated`);
if (n === 0) console.log(`[worker] initial curated sync added ${await syncCurated()} items`);
console.log("[worker] ready");
// Load the embedding + rerank models now, not on the first research run / "Go deeper" click (no-ops with fake embeddings).
embed(["warm up"]).then(() => rerankScores("warm up", ["warm up"])).catch((e) => console.warn("[worker] model warm-up failed:", e));
