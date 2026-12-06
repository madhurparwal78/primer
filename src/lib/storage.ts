import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { mediaDir } from "@/lib/media";
import { getBoss } from "@/lib/research/enqueue";

export type Freed = { items: number; deepdives: number; animations: number; cacheRows: number; runs: number; bytes: number };

const animDir = () => path.join(mediaDir(), "anim");
const MP4 = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.mp4$/;

/**
 * Delete MP4s whose animation row no longer exists. The app mounts media read-only in Docker: there the files are
 * counted and the worker's 'media-gc' job removes them.
 */
export async function sweepMedia(): Promise<number> {
  const names = (await readdir(animDir()).catch(() => [] as string[])).filter((n) => MP4.test(n));
  if (!names.length) return 0;
  const ids = names.map((n) => n.match(MP4)![1]);
  const live = new Set((await q<{ id: string }>(`SELECT id::text AS id FROM animations WHERE id = ANY($1::uuid[])`, [ids])).map((r) => r.id));
  let bytes = 0;
  let readOnly = false;
  for (const n of names) {
    if (live.has(n.match(MP4)![1])) continue;
    const file = path.join(animDir(), n);
    const size = await stat(file).then((s) => s.size, () => -1);
    if (size < 0) continue;
    try {
      await unlink(file);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== "EROFS" && code !== "EACCES" && code !== "EPERM") throw e;
      readOnly = true;
    }
    bytes += size;
  }
  if (readOnly) await (await getBoss()).send("media-gc", {}, { retryLimit: 1 });
  return bytes;
}

/** primer_gc() (db/012) + orphaned media files. Used by POST /api/storage/cleanup, goal deletion and the daily purge. */
export async function collectGarbage(): Promise<Freed> {
  const [r] = await q<{ items: number; deepdives: number; animations: number; cache_rows: number; runs: number; bytes: string }>(
    `SELECT * FROM primer_gc()`,
  );
  const media = await sweepMedia();
  return { items: r.items, deepdives: r.deepdives, animations: r.animations, cacheRows: r.cache_rows, runs: r.runs, bytes: Number(r.bytes) + media };
}

/** Delete a goal (its links, runs, interactions and topic animations cascade), then GC what only it used. null = no such goal. */
export async function deleteGoal(goalId: string): Promise<Pick<Freed, "items" | "deepdives" | "animations" | "bytes"> | null> {
  const [g] = await q<{ animations: number; bytes: string }>(
    `WITH a AS (SELECT count(*)::int AS n, coalesce(sum(pg_column_size(a.*)), 0)::bigint AS sz FROM animations a WHERE a.goal_id = $1),
          d AS (DELETE FROM goals g WHERE g.id = $1 AND g.user_id = $2 RETURNING pg_column_size(g.*)::bigint AS sz)
     SELECT (SELECT n FROM a) AS animations, (SELECT sz FROM a) + d.sz AS bytes FROM d`,
    [goalId, LOCAL_USER],
  );
  if (!g) return null;
  const gc = await collectGarbage();
  return { items: gc.items, deepdives: gc.deepdives, animations: gc.animations + g.animations, bytes: gc.bytes + Number(g.bytes) };
}

/** Forget progress on a goal (views, likes, quiz answers → mastery 0); its content stays. false = no such goal. */
export async function resetGoal(goalId: string): Promise<boolean> {
  const [g] = await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [goalId, LOCAL_USER]);
  if (!g) return false;
  await q(`DELETE FROM interactions WHERE goal_id = $1 AND user_id = $2`, [goalId, LOCAL_USER]);
  return true;
}

export async function mediaBytes(): Promise<number> {
  const names = (await readdir(animDir()).catch(() => [] as string[])).filter((n) => MP4.test(n));
  const sizes = await Promise.all(names.map((n) => stat(path.join(animDir(), n)).then((s) => s.size, () => 0)));
  return sizes.reduce((a, b) => a + b, 0);
}

export async function storageStats() {
  const [r] = await q<{ goals: number; items: number; curatedItems: number; deepdives: number; animations: number; dbBytes: string }>(
    `SELECT (SELECT count(*)::int FROM goals WHERE user_id = $1) AS goals,
            (SELECT count(*)::int FROM content_items) AS items,
            (SELECT count(*)::int FROM content_items WHERE curated) AS "curatedItems",
            (SELECT count(*)::int FROM deepdives) AS deepdives,
            (SELECT count(*)::int FROM animations) AS animations,
            pg_database_size(current_database()) AS "dbBytes"`,
    [LOCAL_USER],
  );
  return { ...r, mediaBytes: await mediaBytes(), dbBytes: Number(r.dbBytes) };
}

/**
 * Remove everything the learner created: goals (runs, links, topic animations cascade), interactions, resume, every
 * non-curated item (deep dives, quizzes, article animations cascade), all deep dives/animations, the search cache and
 * media files. The curated library stays.
 */
export async function wipeAll(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM interactions WHERE user_id = $1`, [LOCAL_USER]);
    await client.query(`DELETE FROM goals WHERE user_id = $1`, [LOCAL_USER]);
    await client.query(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
    await client.query(`DELETE FROM content_items WHERE NOT curated`);
    await client.query(`DELETE FROM deepdives`);
    await client.query(`DELETE FROM animations`);
    await client.query(`DELETE FROM query_cache`);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  await sweepMedia();
}
