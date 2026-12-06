import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { createGoalFromJob } from "@/lib/goals";
import { GET as getResumeRoute, PUT as putResume } from "@/app/api/resume/route";
import { GET as matchRoute } from "@/app/api/resume/match/route";
import { RESUME } from "../unit/resume.test";

// Route handlers need a session: these tests run as the single-user era's 'local' owner.
vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));


const put = (body: unknown, type = "application/json") =>
  putResume(new Request("http://t/api/resume", { method: "PUT", headers: { "content-type": type }, body: JSON.stringify(body) }));
const match = (goalId: string) => matchRoute(new Request(`http://t/api/resume/match?goalId=${goalId}`));
let goalId = "";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
  goalId = await createGoalFromJob(LOCAL_USER, {
    jobText: "Data Engineer (resumetest)\nWe use Python, SQL and Kafka every day. Machine learning experience a plus; machine learning pipelines in Python. Rust is nice to have.",
  });
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = $1`, [goalId]);
  await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
  await pool.end();
});

describe("resume API", () => {
  it("GET before saving: nulls; match 404 without a resume", async () => {
    expect(await (await getResumeRoute(new Request("http://t"))).json()).toEqual({ resume: null, updatedAt: null });
    expect((await match(goalId)).status).toBe(404);
  });

  it("PUT: 415 for non-JSON, 400 for invalid, then saves and round-trips", async () => {
    expect((await put(RESUME, "text/plain")).status).toBe(415);
    expect((await put({ ...RESUME, links: [{ label: "x", url: "javascript:1" }] })).status).toBe(400);
    const ok = await put(RESUME);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    const got = await (await getResumeRoute(new Request("http://t"))).json();
    expect(got.resume).toEqual(RESUME);
    expect(Date.parse(got.updatedAt)).toBeGreaterThan(0);
  });

  it("match: deterministic keyword score against the job text; 404 for unknown/invalid goals", async () => {
    const res = await match(goalId);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.matched).toEqual(expect.arrayContaining(["machine learning", "python", "sql", "kafka"]));
    expect(body.missing).toContain("rust");
    expect(body.score).toBe(Math.round((100 * body.matched.length) / (body.matched.length + body.missing.length)));
    expect(await (await match(goalId)).json()).toEqual(body);
    expect((await match("00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await match("not-a-uuid")).status).toBe(404);
  });
});
