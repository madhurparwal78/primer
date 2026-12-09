process.env.RESEARCH_DAILY_CAP = "1000";

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { runResearch } from "@/lib/research/pipeline";
import { stopBoss } from "@/lib/research/enqueue";
import { GET as feedRoute } from "@/app/api/goals/[id]/feed/route";
import { GET as goalRoute } from "@/app/api/goals/[id]/route";
import { POST as interact } from "@/app/api/interactions/route";
import { POST as reportRoute } from "@/app/api/reports/route";
import { POST as answer } from "@/app/api/quiz/[id]/answer/route";
import { GET as runRoute } from "@/app/api/runs/[id]/route";
import { POST as fromJob } from "@/app/api/goals/from-job/route";
import { POST as postGoal } from "@/app/api/goals/route";
import { GET as matchRoute } from "@/app/api/resume/match/route";
import { PUT as putResume } from "@/app/api/resume/route";
import { GET as getDeep } from "@/app/api/items/[id]/deepdive/route";
import { GET as videoRoute } from "@/app/api/animations/[id]/video/route";
import { POST as researchRoute } from "@/app/api/goals/[id]/research/route";
import { GET as searchRoute } from "@/app/api/search/route";
import type { FeedCard, RawItem, ResearchProgress, StoredTopic } from "@/lib/types";
import { RESUME } from "../unit/resume.test";

// Route handlers need a session: these tests run as the single-user era's 'local' owner.
vi.mock("@/lib/session", () => ({ currentUser: async () => ({ id: "local", email: "local@test", name: "Local", role: "owner" }) }));


const TAG = "zatest";
const send = vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const none = async (): Promise<RawItem[]> => [];
const fixture = (extra: (topic: string) => RawItem[] = () => []) => async (query: string): Promise<RawItem[]> => {
  const topic = query.split(" ")[0];
  return [...Array.from({ length: 6 }, (_, i) => ({
    type: "article" as const, source: "fixture", url: `https://site${i}.example/${TAG}/${topic}`, title: `${topic} part${i} | Example Site`,
    text: `${topic} ${topic} lesson about step${i}x step${i}y. The ${topic} idea is explained with care for learners.`,
    publishedAt: "2020-01-01T00:00:00Z",
  })), ...extra(topic)];
};
async function goal(title: string, context: string | null = null) {
  const [g] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, level, context) VALUES ($1, $2, 'intermediate', $3) RETURNING id`, [LOCAL_USER, title, context]);
  return g.id;
}
async function research(goalId: string, fetchers = { arxiv: fixture(), hn: none, youtube: none, searxng: none, wikipedia: none }) {
  const [r] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(r.id, { fetchers });
  return r.id;
}
const feed = async (goalId: string, qs = "") => (await feedRoute(new Request(`http://t/feed?${qs}`), ctx(goalId))).json() as Promise<{ cards: FeedCard[]; reason?: string }>;
const items = (cards: FeedCard[]) => cards.flatMap((c) => (c.kind === "item" ? [c.item] : []));
const view = (goalId: string, itemId: string, kind = "view") => interact(new Request("http://t", json({ goalId, itemId, kind })));

let goalId = "";
beforeAll(async () => {
  goalId = await goal(`${TAG}a ${TAG}b`);
  await research(goalId, {
    arxiv: fixture((topic) => [{ type: "article", source: "fixture", url: `https://brainly.in/question/${topic}`, title: `${topic} homework`, text: `${topic} ${topic} answer` }]),
    hn: none, youtube: none, searxng: none, wikipedia: none,
  });
});
afterAll(async () => {
  await q(`DELETE FROM goals WHERE title LIKE $1`, [`%${TAG}%`]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1 OR canonical_url LIKE '%brainly%'`, [`%${TAG}%`]);
  await stopBoss();
  await pool.end();
});

describe("stored cards (M3)", () => {
  it("blocked domains never stored; site suffixes stripped from titles", async () => {
    const rows = await q<{ title: string; canonical_url: string }>(
      `SELECT ci.title, ci.canonical_url FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id WHERE gi.goal_id = $1`, [goalId]);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.some((r) => r.canonical_url.includes("brainly"))).toBe(false);
    expect(rows.every((r) => !r.title.includes("|") && !r.title.includes("Example Site"))).toBe(true);
  });
});

describe("feed: review, reasons, toggles (B1, M6, M7)", () => {
  it("fresh=1 with nothing recent → reason none_fresh (not all_seen)", async () => {
    const r = await feed(goalId, "fresh=1");
    expect(items(r.cards)).toHaveLength(0);
    expect(r.reason).toBe("none_fresh");
  });
  it("review=1 before anything was seen → empty; after views → seen cards, weakest topic first, with quizzes", async () => {
    expect((await feed(goalId, "review=1")).reason).toBe("empty");
    const first = items((await feed(goalId)).cards);
    for (const it of first.slice(0, 6)) await view(goalId, it.id);
    await reportRoute(new Request("http://t", json({ goalId, itemId: first[5].id, reason: "thin" })));
    // master topic of first[0] via correct answers → the other topic comes first in review
    const [quiz] = await q<{ id: string; answer_index: number }>(`SELECT id, answer_index FROM quiz_questions WHERE item_id = $1`, [first[0].id]);
    for (let i = 0; i < 4; i++) await answer(new Request("http://t", json({ goalId, choiceIndex: quiz.answer_index })), ctx(quiz.id));
    const r = await feed(goalId, "review=1");
    const rev = items(r.cards);
    expect(new Set(rev.map((c) => c.id))).toEqual(new Set(first.slice(0, 5).map((c) => c.id))); // seen, not the reported one
    expect(rev[0].topic).not.toBe(first[0].topic); // weakest topic first
    expect(r.cards.some((c) => c.kind === "quiz")).toBe(true);
    // a normal session no longer contains seen cards
    expect(items((await feed(goalId)).cards).some((c) => first.slice(0, 6).some((f) => f.id === c.id))).toBe(false);
  });
  it("views alone never raise mastery", async () => {
    const g = await goal(`${TAG}c ${TAG}d`);
    await research(g);
    for (const it of items((await feed(g)).cards)) await view(g, it.id);
    const stats = (await (await goalRoute(new Request("http://t"), ctx(g))).json()).topicStats as { viewed: number; mastery: number }[];
    expect(stats.some((s) => s.viewed > 0)).toBe(true);
    expect(stats.every((s) => s.mastery === 0)).toBe(true);
    expect((await feed(g)).reason).toBe("all_seen");
  });
  it("like/unlike and save/unsave toggle; feed items carry the latest state", async () => {
    const it = items((await feed(goalId)).cards)[0];
    expect([it.liked, it.saved]).toEqual([false, false]);
    for (const kind of ["like", "save", "unlike"]) expect((await view(goalId, it.id, kind)).status).toBe(201);
    const again = items((await feed(goalId)).cards).find((c) => c.id === it.id)!;
    expect([again.liked, again.saved]).toEqual([false, true]);
  });
});

describe("quiz answer (M5)", () => {
  it("always returns a non-empty explanation (fallback names the answer and the card)", async () => {
    const [qz] = await q<{ id: string; answer_index: number; choices: string[]; title: string }>(
      `SELECT qq.id, qq.answer_index, qq.choices, ci.title FROM quiz_questions qq JOIN goal_items gi ON gi.item_id = qq.item_id
         JOIN content_items ci ON ci.id = qq.item_id WHERE gi.goal_id = $1 LIMIT 1`, [goalId]);
    await q(`UPDATE quiz_questions SET explanation = '' WHERE id = $1`, [qz.id]);
    const r = await (await answer(new Request("http://t", json({ goalId, choiceIndex: 0 })), ctx(qz.id))).json();
    expect(r.explanation).toBe(`The answer is "${qz.choices[qz.answer_index]}" — see "${qz.title}".`);
    const bad = await answer(new Request("http://t", json({ goalId, choiceIndex: 99 })), ctx(qz.id));
    expect([bad.status, (await bad.json()).code]).toEqual([400, "invalid_choice_index"]);
  });
});

describe("friendly errors and bad ids (M1)", () => {
  it("non-uuid / unknown ids → 404 {code:'not_found'} everywhere", async () => {
    for (const res of [
      await goalRoute(new Request("http://t"), ctx("nope")), await feedRoute(new Request("http://t/feed"), ctx("nope")),
      await feedRoute(new Request("http://t/feed"), ctx("00000000-0000-4000-8000-000000000000")), await runRoute(new Request("http://t"), ctx("1")),
      await getDeep(new Request("http://t"), ctx("x")), await videoRoute(new Request("http://t"), ctx("../x")),
      await researchRoute(new Request("http://t", json({})), ctx("abc")), await answer(new Request("http://t", json({})), ctx("abc")),
      await searchRoute(new Request("http://t/search?q=vaccines&goalId=nope")),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "We couldn't find that. It may have been removed.", code: "not_found" });
    }
  });
  it("validation errors are plain sentences with stable codes (no zod text)", async () => {
    const res = await postGoal(new Request("http://t", json({ title: "Bake bread", level: "beginner", minutesPerDay: 999, formats: [] })));
    expect([res.status, await res.json()]).toEqual([400, { error: "Pick between 5 and 240 minutes.", code: "invalid_minutes_per_day" }]);
    const nonJson = await postGoal(new Request("http://t", { method: "POST", body: "x" }));
    expect((await nonJson.json()).code).toBe("json_required");
  });
});

describe("progress + queue (B2, M2, M9)", () => {
  it("progress carries items, topics and human source counts", async () => {
    const [run] = await q<{ progress: ResearchProgress }>(`SELECT progress FROM research_runs WHERE goal_id = $1`, [goalId]);
    expect(run.progress).toMatchObject({ stage: "done", topics: 3 });
    expect(run.progress.items).toBeGreaterThan(5);
    expect(run.progress.sourcesHuman).toEqual([expect.stringMatching(/^\d+ research papers$/)]);
  });
  it("queued runs report position, the goal ahead and an ETA", async () => {
    const g1 = await goal(`${TAG} ahead`);
    const g2 = await goal(`${TAG} behind`);
    const progress = JSON.stringify({ stage: "queued", message: "", fetched: {}, llmCalls: 0, llmBudget: 10, round: 0, updatedAt: new Date().toISOString() });
    await q(`INSERT INTO research_runs (goal_id, status, started_at, progress) VALUES ($1, 'running', now(), $2)`, [g1, progress]);
    const [r2] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id, progress) VALUES ($1, $2) RETURNING id`, [g2, progress]);
    const body = await (await runRoute(new Request("http://t"), ctx(r2.id))).json();
    expect(body.progress).toMatchObject({ queuePosition: 2, queuedBehind: `${TAG} ahead` });
    expect(body.progress.etaSeconds).toBeGreaterThan(0);
    expect(body.error_detail).toBeUndefined(); // technical detail never leaves the server
    await q(`DELETE FROM research_runs WHERE goal_id = ANY($1::uuid[])`, [[g1, g2]]);
  });
});

describe("job goals (M4, M9, minor)", () => {
  it("from-job auto-starts research; isJob; resume match only for job goals", async () => {
    send.mockClear();
    const res = await fromJob(new Request("http://t", json({ jobText: `${TAG} Backend engineer\nWe need Python, PostgreSQL and Kubernetes. Python and PostgreSQL daily.` })));
    const { id, runId } = await res.json();
    expect(runId).toEqual(expect.any(String));
    expect(send).toHaveBeenCalledWith("research", { runId }, expect.any(Object));
    expect((await (await goalRoute(new Request("http://t"), ctx(id))).json()).isJob).toBe(true);
    expect((await (await goalRoute(new Request("http://t"), ctx(goalId))).json()).isJob).toBe(false);
    await putResume(new Request("http://t", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(RESUME) }));
    const notJob = await matchRoute(new Request(`http://t/match?goalId=${goalId}`));
    expect([notJob.status, (await notJob.json()).code]).toEqual([422, "not_a_job_goal"]);
    expect((await matchRoute(new Request(`http://t/match?goalId=${id}`))).status).toBe(200);
    await q(`DELETE FROM resumes WHERE user_id = $1`, [LOCAL_USER]);
  });
  it("research for a job goal always plans an 'Interview questions' topic", async () => {
    const g = await goal(`${TAG}e ${TAG}f`, "Senior data engineer. Python, Spark and Airflow every day.");
    await research(g);
    const [{ topics }] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [g]);
    expect(topics.at(-1)).toMatchObject({ name: "Interview questions", phrases: expect.arrayContaining([expect.stringContaining("interview questions")]) });
    expect(topics.length).toBeLessThanOrEqual(6);
  });
});

describe("deep dive sources (M2)", () => {
  it("stored connector names are shown as publishers on read", async () => {
    const [it] = await q<{ id: string }>(`SELECT item_id AS id FROM goal_items WHERE goal_id = $1 LIMIT 1`, [goalId]);
    const article = { title: "T", subtitle: "S", readMinutes: 1, markdown: "x", mermaid: null, scene: null, videos: [], slides: [], flow: null, videoUrl: null,
      sources: [{ n: 1, title: "CDC page", url: "https://www.cdc.gov/vaccines", source: "searxng" }, { n: 2, title: "HN", url: "https://news.ycombinator.com/item?id=1", source: "hn:fresh" }] };
    await q(`INSERT INTO deepdives (item_id, status, article) VALUES ($1, 'ready', $2) ON CONFLICT (item_id) DO UPDATE SET status = 'ready', article = $2`, [it.id, JSON.stringify(article)]);
    const r = await (await getDeep(new Request("http://t"), ctx(it.id))).json();
    expect(r.article.sources.map((s: { source: string }) => s.source)).toEqual(["CDC", "Hacker News"]);
  });
});
