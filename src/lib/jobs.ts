import type { PoolClient } from "pg";
import { pool, q } from "@/lib/db";
import { getBoss } from "@/lib/research/enqueue";
import { aiUser, assertAi } from "@/lib/ai-settings";

const ENQUEUE_FAILED = "enqueue failed";
/** pg-boss expires a job after 30 min (expireInSeconds below); an active row older than this can never finish. */
const STALE = "40 minutes";

/** Every per-user worker job table: (id, user_id, status queued|running|ready|failed, error, error_detail, created_at, updated_at). */
type JobTable =
  | "tailor_jobs" | "resume_imports" | "job_search_runs" | "apply_preps" | "question_gens" | "story_drafts" | "mock_scorings"
  | "company_briefs" | "platform_profile_imports" | "platform_profile_rewrites";
/** Column values written with the final status; jsonb values must already be JSON strings (pg turns JS arrays into SQL arrays). */
type Cols = Record<string, unknown>;

/**
 * One async worker job: a row per request (snapshotting its input), a per-user daily cap, one pg-boss job (never
 * retried: a retry would re-spend the LLM call), an atomic claim, a ready/failed finish and a stale-row reaper.
 */
export function defineJob<Row>(def: {
  table: JobTable;
  queue: string;
  /** Log prefix. */
  tag: string;
  cap: () => number;
  /** The user-facing error for a failed job. */
  failMsg: string;
  /** Columns returned by the claim and passed to `work`. */
  claim: string;
  /** The job itself; returns the columns to set (status defaults to 'ready'). Throwing fails the job with `failMsg`. */
  work: (row: Row, id: string) => Promise<Cols>;
  /** Extra cleanup when `work` throws (e.g. clear a "scoring" flag elsewhere). */
  onFail?: (row: Row) => Promise<unknown>;
  /** SET clause for stale rows (default: failed with `failMsg`). */
  reapSet?: string;
  /**
   * Does `work` need the AI engine? "required" (default): request() refuses (OwnAiRequired) a user who can't use one.
   * "optional": `work` copes without it. "none": no LLM call. `work` always runs as the job's user (aiUser).
   */
  llm?: "required" | "optional" | "none";
}) {
  const { table } = def;
  const reapSet = def.reapSet ?? `status = 'failed', error = '${def.failMsg.replaceAll("'", "''")}', error_detail = 'worker lost'`;
  const reapSql = `UPDATE ${table} SET ${reapSet}, updated_at = now() WHERE status IN ('queued', 'running') AND updated_at < now() - interval '${STALE}'`;
  const finish = (id: string, cols: Cols) => {
    const keys = Object.keys(cols);
    return q(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => cols[k])]);
  };

  return {
    queue: def.queue,
    reapSql,

    /**
     * Queue one: first fails this user's stale rows, then returns an active row matching `active` (SQL over the table,
     * params from $2) instead of a new one; else count + insert under a per-user lock and enqueue.
     */
    async request(userId: string, insert: (c: PoolClient) => Promise<string>, active?: { where: string; params: unknown[] }): Promise<{ id: string } | "daily_limit"> {
      if ((def.llm ?? "required") === "required") await assertAi(userId);
      await q(`${reapSql} AND user_id = $1`, [userId]);
      if (active) {
        const [row] = await q<{ id: string }>(
          `SELECT id FROM ${table} WHERE user_id = $1 AND status IN ('queued', 'running') AND ${active.where} ORDER BY created_at DESC LIMIT 1`, [userId, ...active.params]);
        if (row) return { id: row.id };
      }
      const client = await pool.connect();
      let id: string;
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${table}:${userId}`]);
        const { rows: [{ n }] } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1 AND created_at > now() - interval '24 hours'
              AND error_detail IS DISTINCT FROM '${ENQUEUE_FAILED}'`, [userId]); // never started: doesn't use up the cap
        if (n >= def.cap()) {
          await client.query("ROLLBACK");
          return "daily_limit";
        }
        id = await insert(client);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      try {
        await (await getBoss()).send(def.queue, { id }, { retryLimit: 0, expireInSeconds: 1800 });
      } catch (e) {
        console.error(`[${def.tag}] enqueue failed:`, e);
        await finish(id, { status: "failed", error: def.failMsg, error_detail: ENQUEUE_FAILED });
        throw e;
      }
      return { id };
    },

    /** Worker entry: claim (a duplicate delivery or a reaped row is a no-op), work, finish. */
    async process(id: string): Promise<void> {
      const [row] = await q<Row & { user_id: string }>(`UPDATE ${table} SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING user_id, ${def.claim}`, [id]);
      if (!row) return;
      try {
        await finish(id, { status: "ready", ...(await aiUser.run(row.user_id, () => def.work(row, id))) });
      } catch (e) {
        console.error(`[${def.tag}] ${id} failed:`, e);
        await def.onFail?.(row).catch(() => {});
        await finish(id, { status: "failed", error: def.failMsg, error_detail: (e instanceof Error ? e.message : String(e)).slice(0, 2000) });
      }
    },
  };
}

/** The poll response of a job row: {status, error?, [key]?}, empty values left out. */
export const jobView = <R extends { status: string; error: string | null }, K extends keyof R & string>(row: R, key: K) =>
  ({ status: row.status, ...(row.error ? { error: row.error } : {}), ...(row[key] ? { [key]: row[key] } : {}) }) as { status: string; error?: string } & { [P in K]?: NonNullable<R[P]> };
