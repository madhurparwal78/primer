process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { getBoss, queueInfo, requestResearch, startResearch, stopBoss } from "@/lib/research/enqueue";
import { runInterviewQuestions } from "@/lib/research/questions-job";

const TAG = "zbaprio";
const goals: string[] = [];
const goal = async (kind: "learn" | "job" | "interview", context: string | null = null) => {
  const [g] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level, kind, context) VALUES ($1, $2, 'intermediate', $3, $4) RETURNING id`,
    [LOCAL_USER, `${TAG} ${kind} ${goals.length}`, kind, context]);
  goals.push(g.id);
  return g.id;
};

beforeAll(async () => {
  await q(`DELETE FROM research_runs r USING goals g WHERE g.id = r.goal_id AND g.user_id = $1`, [LOCAL_USER]); // daily cap
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = ANY($1)`, [goals]);
  await stopBoss();
  await pool.end();
});

describe("interview prep is not stuck behind research", () => {
  it("interview questions are written by their own job, with no research run", async () => {
    const id = await goal("interview", "Data Scientist. Python, SQL, machine learning, A/B testing.");
    expect(await runInterviewQuestions(id)).toBeGreaterThanOrEqual(8);
    expect((await q(`SELECT 1 FROM research_runs WHERE goal_id = $1`, [id])).length).toBe(0);
    expect(await runInterviewQuestions(id)).toBe(0); // idempotent
    expect(await runInterviewQuestions(await goal("learn"))).toBe(0); // learning goals don't get one
  });

  it("goal creation queues the question job at once for job goals only", async () => {
    const job = await goal("job", "ML Engineer. PyTorch, MLOps.");
    const learn = await goal("learn");
    await startResearch(job);
    await startResearch(learn);
    const queued = await (await getBoss()).fetch<{ goalId: string }>("interview-questions", { batchSize: 50 });
    const ids = queued.map((j) => j.data.goalId);
    expect(ids).toContain(job);
    expect(ids).not.toContain(learn);
  });

  it("queued job/interview research runs are claimed before older learning runs", async () => {
    await q(`DELETE FROM research_runs r USING goals g WHERE g.id = r.goal_id AND g.user_id = $1`, [LOCAL_USER]); // the test above used 2 of the 3/day
    const learn = await goal("learn");
    const prep = await goal("interview", "Analyst. SQL.");
    const a = await requestResearch(learn);
    const b = await requestResearch(prep);
    if (!("runId" in a) || !("runId" in b)) throw new Error("enqueue refused");
    const [ia, ib] = [await queueInfo(a.runId), await queueInfo(b.runId)];
    expect(ib.queuePosition, JSON.stringify({ ia, ib })).toBeLessThan(ia.queuePosition!);
    // Other test files leave research jobs queued: claim one at a time (a batch's rows come back unordered) until both
    // of ours came out.
    const fetched: string[] = [];
    for (let i = 0; i < 500 && !(fetched.includes(a.runId) && fetched.includes(b.runId)); i++) {
      const batch = await (await getBoss()).fetch<{ runId: string }>("research", { batchSize: 1 });
      if (!batch.length) break;
      fetched.push(...batch.map((j) => j.data.runId));
    }
    expect(fetched.indexOf(b.runId)).toBeGreaterThanOrEqual(0);
    expect(fetched.indexOf(b.runId)).toBeLessThan(fetched.indexOf(a.runId));
  });
});
