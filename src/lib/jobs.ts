import type { PoolClient } from "pg";
import { pool, q } from "@/lib/db";
import { getBoss } from "@/lib/research/enqueue";

export const ENQUEUE_FAILED = "enqueue failed";

/**
 * Per-user daily-capped worker job (tailoring, resume import): count + insert under a per-user lock, then enqueue once
 * (a retry would re-spend the LLM call). A failed enqueue marks the row failed with `failMsg`.
 */
export async function cappedJob(opts: {
  userId: string; table: "tailor_jobs" | "resume_imports" | "job_search_runs" | "apply_preps" | "question_gens" | "platform_profile_imports" | "platform_profile_rewrites"; cap: number; queue: string; failMsg: string;
  insert: (c: PoolClient) => Promise<string>;
}): Promise<{ id: string } | "daily_limit"> {
  const client = await pool.connect();
  let id: string;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${opts.table}:${opts.userId}`]);
    const { rows: [{ n }] } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${opts.table} WHERE user_id = $1 AND created_at > now() - interval '24 hours'
          AND error_detail IS DISTINCT FROM '${ENQUEUE_FAILED}'`, [opts.userId]); // never started: doesn't use up the cap
    if (n >= opts.cap) {
      await client.query("ROLLBACK");
      return "daily_limit";
    }
    id = await opts.insert(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  try {
    await (await getBoss()).send(opts.queue, { id }, { retryLimit: 0, expireInSeconds: 1800 });
  } catch (e) {
    console.error(`[jobs] ${opts.queue} enqueue failed:`, e);
    await q(`UPDATE ${opts.table} SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE id = $1`, [id, opts.failMsg, ENQUEUE_FAILED]);
    throw e;
  }
  return { id };
}
