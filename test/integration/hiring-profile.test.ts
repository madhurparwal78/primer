process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { createGoalFromJob } from "@/lib/goals";
import { saveResume } from "@/lib/resume";
import { getFeed } from "@/lib/feed";
import { llmObject } from "@/lib/llm";
import { runResearch } from "@/lib/research/pipeline";
import { GET as getProfileRoute, PUT as putProfileRoute } from "@/app/api/profile/route";
import { GET as blueprintRoute } from "@/app/api/blueprint/route";
import { GET as checksRoute } from "@/app/api/resume/checks/route";
import { RESUME } from "../unit/resume.test";
import type { RawItem } from "@/lib/types";

vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));
vi.mock("@/lib/llm", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/llm")>();
  return { ...m, llmObject: vi.fn(m.llmObject) };
});

const TAG = "zb1hiring";
const PROFILE = { roleFamily: "software", roleTitle: "Software Engineer", level: "fresher", region: "india", yearsExperience: 0, targetCompanies: ["TCS"] };
const put = (body: unknown) =>
  putProfileRoute(new Request("http://t/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const json = async (r: Response | Promise<Response>) => (await r).json();
const goals: string[] = [];

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  await q(`DELETE FROM career_profiles WHERE user_id = $1`, [LOCAL_USER]);
  await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = ANY($1)`, [goals]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://example.test/${TAG}/%`]);
  await q(`DELETE FROM career_profiles WHERE user_id = $1`, [LOCAL_USER]);
  await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
  await pool.end();
});

describe("career profile + blueprint API", () => {
  it("profile: null, 400 on invalid, saves and round-trips", async () => {
    expect(await json(getProfileRoute(new Request("http://t")))).toEqual({ profile: null });
    const bad = await put({ ...PROFILE, level: "junior" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe("invalid_level");
    const ok = await put(PROFILE);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ profile: PROFILE });
    expect(await json(getProfileRoute(new Request("http://t")))).toEqual({ profile: PROFILE });
  });

  it("blueprint: from the profile, overridden by query params; 400 on bad params", async () => {
    const mine = await json(blueprintRoute(new Request("http://t/api/blueprint")));
    expect(mine.blueprint).toMatchObject({ roleFamily: "software", level: "fresher", region: "india" });
    expect(mine.blueprint.rounds[0].id).toBe("aptitude");
    const pm = await json(blueprintRoute(new Request("http://t/api/blueprint?roleFamily=product&level=senior&region=global")));
    expect(pm.blueprint.rounds.map((r: { id: string }) => r.id)).toContain("product_sense");
    expect((await json(blueprintRoute(new Request("http://t/api/blueprint?level=staff")))).blueprint).toMatchObject({ roleFamily: "software", level: "staff" });
    expect((await blueprintRoute(new Request("http://t/api/blueprint?level=junior"))).status).toBe(400);
  });
});

describe("resume checks API", () => {
  it("404 without a resume; checks without a goal; recruiter search match with a job goal", async () => {
    const none = await checksRoute(new Request("http://t/api/resume/checks"));
    expect(none.status).toBe(200); // empty state, not a 404
    expect(await none.json()).toMatchObject({ empty: true, message: expect.stringMatching(/resume/i), knockouts: [], searchMatch: null });
    await saveResume(LOCAL_USER, RESUME);
    const plain = await json(checksRoute(new Request("http://t/api/resume/checks")));
    expect(Object.keys(plain).sort()).toEqual(["knockouts", "length", "parseSafety", "regional", "searchMatch", "skim"]);
    expect(plain.searchMatch).toBeNull();
    expect(plain.length.recommended).toBe("1"); // the profile says fresher
    const goalId = await createGoalFromJob(LOCAL_USER, { jobText: `Data Engineer (${TAG})\nWe use Python, SQL and Kafka. Rust is nice to have. 3+ years of experience.` });
    goals.push(goalId);
    const withJob = await json(checksRoute(new Request(`http://t/api/resume/checks?goalId=${goalId}`)));
    expect(withJob.searchMatch.matched).toEqual(expect.arrayContaining(["python", "sql", "kafka"]));
    expect(withJob.knockouts.some((k: { issue: string }) => /at least 3 years/.test(k.issue))).toBe(true); // profile: 0 years
    expect((await checksRoute(new Request("http://t/api/resume/checks?goalId=00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await checksRoute(new Request("http://t/api/resume/checks?goalId=nope"))).status).toBe(404);
  });
});

describe("interview-first research and feed", () => {
  it("job goal PLAN prompt carries the profile's blueprint rounds, most important first", async () => {
    const goalId = await createGoalFromJob(LOCAL_USER, { jobText: `Graduate Engineer Trainee ${TAG}\nJava, SQL and problem solving.` });
    goals.push(goalId);
    vi.mocked(llmObject).mockClear();
    const none = async (): Promise<RawItem[]> => [];
    const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
    await runResearch(r.id, { fetchers: { arxiv: none, hn: none, youtube: none, searxng: none, wikipedia: none } });
    const plan = vi.mocked(llmObject).mock.calls.map((c) => c[2]).find((p) => p.startsWith("[[PLAN]]"))!;
    expect(plan).toContain("Interview rounds for a fresher software role (india)");
    expect(plan).toContain("Quantitative aptitude");
    expect(plan).toContain("OOP; DBMS and SQL");
    expect(plan.indexOf("Coding interview")).toBeLessThan(plan.indexOf("Online aptitude test"));
  });

  it("job goals open each topic on a question; learning goals on the explanation", async () => {
    const topics = [{ name: `${TAG}t`, order: 0, phrases: [`${TAG}t`] }];
    const make = async (kind: string) => {
      const [g] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level, topics, kind) VALUES ($1, $2, 'intermediate', $3, $4) RETURNING id`,
        [LOCAL_USER, `${TAG} ${kind}`, JSON.stringify(topics), kind]);
      goals.push(g.id);
      return g.id;
    };
    const [jobGoal, learnGoal] = [await make("job"), await make("learn")];
    const items = await q<{ id: string }>(
      `INSERT INTO content_items (type, canonical_url, title, summary, source, role, key_points)
       SELECT 'article', 'https://example.test/${TAG}/' || i, '${TAG}t item ' || i, 's', 'fixture', CASE WHEN i = 0 THEN 'concept' ELSE 'deep' END, ARRAY['point']
         FROM generate_series(0, 2) i RETURNING id`);
    for (const g of [jobGoal, learnGoal]) {
      await q(`INSERT INTO goal_items (goal_id, item_id, topic, relevance) SELECT $1, unnest($2::uuid[]), $3, 0.9`, [g, items.map((x) => x.id), topics[0].name]);
    }
    await q(`INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation) VALUES ($1, 'Which?', ARRAY['a','b'], 0, '')`, [items[0].id]);
    const job = await getFeed(jobGoal, () => 0.5);
    expect(job[0].kind).toBe("quiz");
    expect(job.filter((c) => c.kind === "item")).toHaveLength(2); // concept + at most one reading card
    const learn = await getFeed(learnGoal, () => 0.5);
    expect(learn[0].kind).toBe("item");
    expect(learn.filter((c) => c.kind === "item")).toHaveLength(3);
  });
});
