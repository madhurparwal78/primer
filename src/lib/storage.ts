import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { q, pool } from "@/lib/db";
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
export async function deleteGoal(userId: string, goalId: string): Promise<Pick<Freed, "items" | "deepdives" | "animations" | "bytes"> | null> {
  const [g] = await q<{ animations: number; bytes: string }>(
    `WITH a AS (SELECT count(*)::int AS n, coalesce(sum(pg_column_size(a.*)), 0)::bigint AS sz FROM animations a WHERE a.goal_id = $1),
          d AS (DELETE FROM goals g WHERE g.id = $1 AND g.user_id = $2 RETURNING pg_column_size(g.*)::bigint AS sz)
     SELECT (SELECT n FROM a) AS animations, (SELECT sz FROM a) + d.sz AS bytes FROM d`,
    [goalId, userId],
  );
  if (!g) return null;
  const gc = await collectGarbage();
  return { items: gc.items, deepdives: gc.deepdives, animations: gc.animations + g.animations, bytes: gc.bytes + Number(g.bytes) };
}

/** Forget progress on a goal (views, likes, quiz answers → mastery 0); its content stays. false = no such goal. */
export async function resetGoal(userId: string, goalId: string): Promise<boolean> {
  const [g] = await q(`SELECT 1 FROM goals WHERE id = $1 AND user_id = $2`, [goalId, userId]);
  if (!g) return false;
  await q(`DELETE FROM interactions WHERE goal_id = $1 AND user_id = $2`, [goalId, userId]);
  return true;
}

export async function mediaBytes(): Promise<number> {
  const names = (await readdir(animDir()).catch(() => [] as string[])).filter((n) => MP4.test(n));
  const sizes = await Promise.all(names.map((n) => stat(path.join(animDir(), n)).then((s) => s.size, () => 0)));
  return sizes.reduce((a, b) => a + b, 0);
}

/** The caller's own counts (items/deep dives/animations reachable from their goals); disk usage only for the owner. */
export async function storageStats(user: { id: string; role: string }) {
  const [r] = await q<{ goals: number; items: number; curatedItems: number; deepdives: number; animations: number }>(
    `WITH mine AS (SELECT DISTINCT gi.item_id FROM goal_items gi JOIN goals g ON g.id = gi.goal_id WHERE g.user_id = $1)
     SELECT (SELECT count(*)::int FROM goals WHERE user_id = $1) AS goals,
            (SELECT count(*)::int FROM mine) AS items,
            (SELECT count(*)::int FROM content_items WHERE curated) AS "curatedItems",
            (SELECT count(*)::int FROM deepdives d JOIN mine m ON m.item_id = d.item_id) AS deepdives,
            (SELECT count(*)::int FROM animations a
              WHERE a.goal_id IN (SELECT id FROM goals WHERE user_id = $1) OR a.item_id IN (SELECT item_id FROM mine)) AS animations`,
    [user.id],
  );
  if (user.role !== "owner") return r;
  const [{ dbBytes }] = await q<{ dbBytes: string }>(`SELECT pg_database_size(current_database()) AS "dbBytes"`);
  return { ...r, mediaBytes: await mediaBytes(), dbBytes: Number(dbBytes) };
}

/**
 * Remove everything this user created: goals (runs, links, topic animations, interview questions cascade), interactions,
 * resume, tailored copies, tailoring jobs, applications, deep-dive requests; then GC drops content no remaining goal uses. Other users' data and the curated library stay.
 */
/**
 * Every table holding a user's own data, children before parents. The account itself (users, Better Auth's
 * user/session/account) is kept. test/integration/storage-wipe-coverage.test.ts fails if a table with a user_id
 * column is missing here, so new features can't silently escape "Delete all my data".
 */
export const USER_DATA_TABLES = [
  "platform_profile_rewrites", "platform_profile_imports", "platform_profiles", "board_comments", "board_entries", "item_reports",
  "interactions", "mock_scorings", "mock_sessions", "story_drafts", "stories", "company_briefs", "apply_preps",
  "test_attempts", "question_gens", "interview_questions", "job_matches", "job_search_runs", "job_searches",
  "applications", "resume_versions", "tailor_jobs", "resume_imports", "deepdive_requests", "goals", "resumes",
  "career_profiles", "user_ai_settings", "ai_tests",
] as const;

export async function wipeUser(userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const table of USER_DATA_TABLES) await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  await collectGarbage();
}
