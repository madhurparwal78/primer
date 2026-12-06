import { PgBoss } from "pg-boss";
import { config } from "@/lib/config";
import { q, pool, LOCAL_USER } from "@/lib/db";
import type { ResearchProgress } from "@/lib/types";

const g = globalThis as typeof globalThis & { __primerBoss?: Promise<PgBoss> };

/** Active runs older than the job expiry can never finish (send failed / worker crashed): free the goal. */
export const REAP_STALE_RUNS_SQL = `UPDATE research_runs SET status = 'failed', error = 'worker lost', finished_at = now()
  WHERE status IN ('queued', 'running') AND created_at < now() - interval '1 hour'`;

export function getBoss(): Promise<PgBoss> {
  g.__primerBoss ??= (async () => {
    const boss = new PgBoss(config.DATABASE_URL);
    boss.on("error", (e) => console.error("[pg-boss]", e));
    await boss.start();
    for (const name of ["research", "animate", "deepdive"]) await boss.createQueue(name); // pg-boss v10+: queues must exist
    return boss;
  })();
  return g.__primerBoss;
}

export async function stopBoss(): Promise<void> {
  const p = g.__primerBoss;
  g.__primerBoss = undefined;
  if (p) await (await p).stop();
}

type Refused = { error: string; status: 409 | 429 };
const BUSY: Refused = { error: "Research is already running for this goal.", status: 409 };

export async function requestResearch(goalId: string): Promise<{ runId: string } | Refused> {
  const client = await pool.connect();
  let runId: string;
  try {
    await client.query("BEGIN");
    // Serializes this user's enqueues so the daily cap can't be raced; the partial unique index backs up the 409.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LOCAL_USER]);
    await client.query(REAP_STALE_RUNS_SQL);
    const refused = await (async (): Promise<Refused | null> => {
      const busy = await client.query(`SELECT 1 FROM research_runs WHERE goal_id = $1 AND status IN ('queued', 'running')`, [goalId]);
      if (busy.rowCount) return BUSY;
      const recent = await client.query(
        `SELECT 1 FROM research_runs WHERE goal_id = $1 AND status = 'succeeded'
            AND finished_at > now() - make_interval(mins => $2::int) LIMIT 1`,
        [goalId, config.RESEARCH_COOLDOWN_MIN],
      );
      if (recent.rowCount) return { error: `Please wait ${config.RESEARCH_COOLDOWN_MIN} minutes between research runs.`, status: 429 };
      const cap = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM research_runs r JOIN goals g ON g.id = r.goal_id
          WHERE g.user_id = $1 AND r.created_at > now() - interval '24 hours'`,
        [LOCAL_USER],
      );
      if (cap.rows[0].n >= config.RESEARCH_DAILY_CAP) return { error: "Daily research limit reached.", status: 429 };
      return null;
    })();
    if (refused) {
      await client.query("ROLLBACK");
      return refused;
    }
    const progress: ResearchProgress = {
      stage: "queued", message: "Waiting for the research worker", fetched: {}, llmCalls: 0, llmBudget: config.MAX_LLM_CALLS, round: 0,
      updatedAt: new Date().toISOString(),
    };
    runId = (await client.query<{ id: string }>(
      `INSERT INTO research_runs (goal_id, progress) VALUES ($1, $2) RETURNING id`, [goalId, JSON.stringify(progress)],
    )).rows[0].id;
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    if ((e as { code?: string }).code === "23505") return BUSY;
    throw e;
  } finally {
    client.release();
  }

  try {
    // One attempt only (a retry would re-spend the LLM budget); expiry matches the 1h stale-run reaper.
    await (await getBoss()).send("research", { runId }, { retryLimit: 0, expireInSeconds: 3600 });
  } catch (e) {
    await q(`UPDATE research_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [
      runId, `enqueue failed: ${e instanceof Error ? e.message : String(e)}`,
    ]);
    throw e;
  }
  return { runId };
}
