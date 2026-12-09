import { PgBoss } from "pg-boss";
import { config } from "@/lib/config";
import { q, pool } from "@/lib/db";
import type { ResearchProgress } from "@/lib/types";

const g = globalThis as typeof globalThis & { __primerBoss?: Promise<PgBoss> };

/** Active runs older than the job expiry can never finish (send failed / worker crashed): free the goal. */
export const REAP_STALE_RUNS_SQL = `UPDATE research_runs SET status = 'failed', error = 'Research was interrupted. Try again.', error_detail = 'worker lost', finished_at = now()
  WHERE status IN ('queued', 'running') AND created_at < now() - interval '1 hour'`;

/**
 * Deep dives / tailor / import jobs claimed by a worker that died (container recreated mid-job) never finish: past the jobs' 30 min
 * expiry they are failed so a later request (or pregen) can retry them (videos: requeueStaleVideos). Queued rows are left alone (their job waits).
 */
export const REAP_STALE_JOBS_SQL = [
  `UPDATE deepdives SET status = 'failed', error = 'Couldn''t write this article right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status = 'running' AND updated_at < now() - interval '40 minutes'`,
  `UPDATE tailor_jobs SET status = 'failed', error = 'Couldn''t tailor your resume right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE resume_imports SET status = 'failed', text = NULL, error = 'Couldn''t read your resume right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE job_search_runs SET status = 'failed', error = 'Couldn''t reach any job source right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE question_gens SET status = 'failed', error = 'Couldn''t write new questions right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE apply_preps SET status = 'failed', error = 'Couldn''t prepare this application right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE platform_profile_rewrites SET status = 'failed', error = 'Couldn''t write suggestions right now. Try again in a few minutes.', error_detail = 'worker lost', updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
  `UPDATE platform_profile_imports SET status = 'ready', text = NULL, warnings = warnings || 'Some text outside the known sections wasn''t read: check the draft before saving.'::text, updated_at = now()
    WHERE status IN ('queued', 'running') AND updated_at < now() - interval '40 minutes'`,
];

/**
 * Every pg-boss queue, created by getBoss() in both the app and the worker (pg-boss v10+: sending to a missing queue
 * throws "Queue … does not exist"). Interactive = a user is waiting on the result: the worker runs them with their own
 * concurrency and their LLM calls jump ahead of background ones (llm.ts lanes). test/unit/queues.test.ts checks that
 * every queue name used in src is listed here.
 */
export const INTERACTIVE_QUEUES = ["interview-questions", "mock-score", "story-draft", "company-brief", "apply-prep", "tailor", "question-gen", "resume-import", "platform-import", "profile-rewrite"] as const;
export const BACKGROUND_QUEUES = [
  "research", "deepdive", "animate", "render", "media-gc", "job-search", "job-search-daily", "curated-sync", "youtube-purge",
] as const;
export const QUEUES: readonly string[] = [...INTERACTIVE_QUEUES, ...BACKGROUND_QUEUES];

export function getBoss(): Promise<PgBoss> {
  g.__primerBoss ??= (async () => {
    // 30 s connect timeout: tolerate CPU-heavy stretches (local embeddings, reranker) in the same worker process.
    // LISTEN/NOTIFY: a learner's "Go deeper" / research click wakes the worker at once instead of on its next 2 s poll.
    const boss = new PgBoss({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 30_000, useListenNotify: true });
    boss.on("error", (e) => console.error("[pg-boss]", e));
    await boss.start();
    for (const name of QUEUES) {
      await boss.createQueue(name, { notify: true });
      await boss.updateQueue(name, { notify: true }); // queues created before notify existed
    }
    return boss;
  })();
  return g.__primerBoss;
}

export async function stopBoss(): Promise<void> {
  const p = g.__primerBoss;
  g.__primerBoss = undefined;
  if (p) await (await p).stop();
}

type Refused = { error: string; code: string; status: 409 | 429 };
const BUSY: Refused = { error: "Research is already running for this goal.", code: "research_running", status: 409 };

export async function requestResearch(goalId: string): Promise<{ runId: string } | Refused> {
  const client = await pool.connect();
  let runId: string;
  let kind = "learn";
  try {
    await client.query("BEGIN");
    // Serializes this user's enqueues so the daily cap can't be raced; the partial unique index backs up the 409.
    // The daily cap is per goal owner (routes check the caller owns the goal).
    const goal = (await client.query<{ user_id: string; kind: string }>(`SELECT user_id, kind FROM goals WHERE id = $1`, [goalId])).rows[0];
    const owner = goal?.user_id ?? "";
    kind = goal?.kind ?? "learn";
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [owner]);
    await client.query(REAP_STALE_RUNS_SQL);
    const refused = await (async (): Promise<Refused | null> => {
      const busy = await client.query(`SELECT 1 FROM research_runs WHERE goal_id = $1 AND status IN ('queued', 'running')`, [goalId]);
      if (busy.rowCount) return BUSY;
      const recent = await client.query(
        `SELECT 1 FROM research_runs WHERE goal_id = $1 AND status = 'succeeded'
            AND finished_at > now() - make_interval(mins => $2::int) LIMIT 1`,
        [goalId, config.RESEARCH_COOLDOWN_MIN],
      );
      if (recent.rowCount) {
        return { error: `This goal was just researched. Try again in ${config.RESEARCH_COOLDOWN_MIN} minutes.`, code: "research_cooldown", status: 429 };
      }
      const cap = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM research_runs r JOIN goals g ON g.id = r.goal_id
          WHERE g.user_id = $1 AND r.created_at > now() - interval '24 hours'`,
        [owner],
      );
      if (cap.rows[0].n >= config.RESEARCH_DAILY_CAP) {
        return { error: "You've reached today's research limit. Try again tomorrow.", code: "daily_limit", status: 429 };
      }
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
    await (await getBoss()).send("research", { runId }, { retryLimit: 0, expireInSeconds: 3600, priority: researchPriority(kind) });
  } catch (e) {
    await q(`UPDATE research_runs SET status = 'failed', error = $2, error_detail = $3, finished_at = now() WHERE id = $1`, [
      runId, "Couldn't start research right now. Try again in a minute.", `enqueue failed: ${e instanceof Error ? e.message : String(e)}`,
    ]);
    throw e;
  }
  return { runId };
}

/** Job and interview prep runs jump queued learning runs (pg-boss fetches higher priority first, then creation order). */
export const researchPriority = (kind: string) => (kind === "job" || kind === "interview" ? 10 : 0);
const PRIORITY_SQL = (alias: string) => `CASE WHEN ${alias}.kind IN ('job', 'interview') THEN 10 ELSE 0 END`;

/**
 * Job/interview goals: write the likely interview questions now, as their own interactive job, instead of after a
 * full research run. One per goal (singletonKey); never fatal.
 */
export async function requestInterviewQuestions(goalId: string): Promise<boolean> {
  const [g] = await q<{ kind: string }>(`SELECT kind FROM goals WHERE id = $1`, [goalId]);
  if (!g || g.kind === "learn") return false;
  try {
    await (await getBoss()).send("interview-questions", { goalId }, { retryLimit: 0, expireInSeconds: 1800, singletonKey: goalId });
    return true;
  } catch (e) {
    console.error("[research] interview questions enqueue failed:", e);
    return false;
  }
}

/** Goal creation with autoResearch: the goal exists either way; a refused or failed enqueue is reported, not fatal. */
export async function startResearch(goalId: string): Promise<{ runId: string | null; researchError?: string }> {
  await requestInterviewQuestions(goalId);
  try {
    const r = await requestResearch(goalId);
    return "runId" in r ? { runId: r.runId } : { runId: null, researchError: r.error };
  } catch (e) {
    console.error("[research] enqueue failed:", e);
    return { runId: null, researchError: "Couldn't start research right now. Try again in a minute." };
  }
}

/**
 * Where a queued/running run stands: runs ahead of it (one worker processes them in creation order), the goal it waits
 * behind, and an ETA from the median of the last 20 finished runs.
 */
export async function queueInfo(runId: string, viewerId?: string): Promise<{ queuePosition?: number; queuedBehind?: string; etaSeconds?: number }> {
  const [r] = await q<{ status: string; created_at: Date; started_at: Date | null }>(
    `SELECT status, created_at, started_at FROM research_runs WHERE id = $1`, [runId]);
  if (!r) return {};
  const [{ median }] = await q<{ median: number | null }>(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at - started_at))::float8 AS median
       FROM (SELECT finished_at, started_at FROM research_runs WHERE status = 'succeeded' AND started_at IS NOT NULL
              ORDER BY finished_at DESC LIMIT 20) x`,
  );
  const typical = median ?? 600;
  if (r.status === "running") {
    return { queuePosition: 0, etaSeconds: Math.max(30, Math.round(typical - (Date.now() - (r.started_at ?? r.created_at).getTime()) / 1000)) };
  }
  // Other learners' goal titles are private: only the viewer's own goals are named.
  const ahead = await q<{ title: string | null; status: string; started_at: Date | null }>(
    `WITH me AS (SELECT r.created_at, r.id, ${PRIORITY_SQL("g")} AS prio FROM research_runs r JOIN goals g ON g.id = r.goal_id WHERE r.id = $1)
     SELECT CASE WHEN g.user_id = $2 THEN g.title END AS title, r.status, r.started_at FROM research_runs r JOIN goals g ON g.id = r.goal_id, me
      WHERE r.status IN ('queued', 'running') AND r.id <> $1
        -- ahead = running, or queued with a higher priority, or the same priority and older (compare in SQL: a JS Date
        -- drops Postgres's microseconds, so runs created in the same millisecond looked "not ahead")
        AND (r.status = 'running' OR ${PRIORITY_SQL("g")} > me.prio OR (${PRIORITY_SQL("g")} = me.prio AND (r.created_at, r.id) < (me.created_at, me.id)))
      ORDER BY r.status = 'running' DESC, ${PRIORITY_SQL("g")} DESC, r.created_at, r.id`,
    [runId, viewerId ?? null],
  );
  const runningLeft = ahead.filter((a) => a.status === "running")
    .reduce((t, a) => t + Math.max(30, typical - (Date.now() - (a.started_at?.getTime() ?? Date.now())) / 1000), 0);
  const waitingAhead = ahead.filter((a) => a.status === "queued").length;
  return {
    queuePosition: ahead.length + 1,
    ...(ahead.at(-1)?.title ? { queuedBehind: ahead.at(-1)!.title! } : {}),
    etaSeconds: Math.round(runningLeft + (waitingAhead + 1) * typical),
  };
}
