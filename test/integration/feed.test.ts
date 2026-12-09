process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { runResearch } from "@/lib/research/pipeline";
import { seededRng } from "@/lib/aptitude";
import { getFeed, topicStats } from "@/lib/feed";
import { hybridSearch } from "@/lib/search";
import type { ContentType, FeedCard, RawItem } from "@/lib/types";

const TAG = "zftest"; // constant: fresh primer_test DB per run; hash embeddings see the same tokens every run
const TOPICS = [`${TAG}p`, `${TAG}q`, `${TAG}r`];
const TYPES: ContentType[] = ["paper", "video", "article", "news", "resource"];
// Mock plan topics = goal-title words; phrases start with the topic name ⇒ 8 old items + 2 fresh = 10 per topic (= cap).
const fetchArxiv = async (query: string): Promise<RawItem[]> => {
  const topic = query.split(" ")[0];
  return Array.from({ length: 8 }, (_, i) => ({
    type: TYPES[i % TYPES.length],
    url: `https://example.test/${TAG}/${topic}/${i}`,
    title: `${topic} item${i}${topic === TOPICS[0] && i === 7 ? ` kw${TAG}` : ""}`,
    text: `${topic} ${topic} lesson about u${i}x u${i}y`,
    source: "fixture",
    publishedAt: "2020-01-01T00:00:00Z",
  }));
};
// "New this month": only the fresh HN search returns (recent) items — 2 per topic.
const fetchHn = async (query: string, opts?: { fresh?: boolean }): Promise<RawItem[]> => {
  const topic = query.split(" ")[0];
  return opts?.fresh
    ? [0, 1].map((i) => ({
        type: "news" as const, url: `https://example.test/${TAG}/${topic}/fresh${i}`, title: `${topic} news${i}`,
        text: `${topic} ${topic} lesson about fresh${i}x`, source: "hn", publishedAt: new Date(Date.now() - i * 86_400_000).toISOString(),
      }))
    : [];
};
const none = async (): Promise<RawItem[]> => [];
let goalId = "";

const itemCards = (cards: FeedCard[]) => cards.flatMap((c) => (c.kind === "item" ? [c.item] : []));
const interact = (itemId: string, kind: string) =>
  q(`INSERT INTO interactions (user_id, goal_id, item_id, kind) VALUES ($1, $2, $3, $4)`, [LOCAL_USER, goalId, itemId, kind]);

beforeAll(async () => {
  [{ id: goalId }] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level) VALUES ($1, $2, 'intermediate') RETURNING id`,
    [LOCAL_USER, TOPICS.join(" ")],
  );
  const [run] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(run.id, { fetchers: { arxiv: fetchArxiv, hn: fetchHn, youtube: none, searxng: none, wikipedia: none } });
  const [{ status, items_added }] = await q<{ status: string; items_added: number }>(`SELECT * FROM research_runs WHERE id = $1`, [run.id]);
  expect(status).toBe("succeeded");
  expect(items_added).toBe(30); // 8 + 2 fresh per topic
});

afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = $1`, [goalId]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://example.test/${TAG}/%`]);
  await pool.end();
});

describe("feed", () => {
  it("fresh=1 returns only items published in the last 30 days", async () => {
    const items = itemCards(await getFeed(goalId, Math.random, { fresh: true }));
    expect(items.map((c) => c.title).sort()).toEqual(TOPICS.flatMap((t) => [`${t} news0`, `${t} news1`]).sort());
  });

  it("topic=<name> returns only that topic; an unknown topic yields just session_end", async () => {
    const cards = await getFeed(goalId, Math.random, { topic: TOPICS[1] });
    const items = itemCards(cards);
    expect(items.length).toBeGreaterThan(5);
    expect(items.every((c) => c.topic === TOPICS[1])).toBe(true);
    expect(items.every((c) => c.flow?.length === 3)).toBe(true); // mock enrich returns a grounded 3-step flow
    expect(await getFeed(goalId, Math.random, { topic: "nope" })).toEqual([{ kind: "session_end", viewed: 0, quizzed: 0 }]);
  });

  it("returns one lesson block per topic in curriculum order: animation in the visual slot, recall quiz in the block", async () => {
    const cards = await getFeed(goalId, seededRng(7));
    const items = itemCards(cards);
    expect(items).toHaveLength(20);
    const order = items.map((c) => TOPICS.indexOf(c.topic!));
    // lessons in curriculum order, at most 3 cards of one topic in a row (chunks, round-robin)
    expect(order.slice(0, 9)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
    expect(order.every((t, i) => i < 3 || !(order[i - 1] === t && order[i - 2] === t && order[i - 3] === t))).toBe(true);
    expect(new Set(order).size).toBe(3);
    const firstQuiz = cards.findIndex((c) => c.kind === "quiz");
    const lesson = cards.slice(0, firstQuiz);
    expect(lesson.every((c) => (c.kind === "item" ? c.item.topic === TOPICS[0] : c.kind === "animation" && c.animation.topic === TOPICS[0]))).toBe(true);
    expect(lesson.filter((c) => c.kind === "animation")).toHaveLength(1);
    const anim = lesson.find((c) => c.kind === "animation");
    if (anim?.kind === "animation") expect(anim.animation).toMatchObject({ topic: TOPICS[0], videoUrl: null, scene: { steps: expect.any(Array) } });
    const recall = cards[firstQuiz];
    if (recall.kind === "quiz") expect(itemCards(lesson).map((c) => c.id)).toContain(recall.itemId);
    expect(cards.filter((c) => c.kind === "animation")).toHaveLength(3);
    expect(cards.at(-1)).toMatchObject({ kind: "session_end", viewed: 20 });
    expect((cards.at(-1) as { quizzed: number }).quizzed).toBeGreaterThanOrEqual(3);
    expect(Object.keys(items[0])).not.toContain("emb"); // embeddings never leave the server
    expect(items.every((c) => Array.isArray(c.keyPoints) && c.keyPoints.length > 0 && c.about && c.learn?.startsWith("Explain"))).toBe(true);
    expect(items.every((c) => ["concept", "visual", "example", "deep"].includes(c.role!))).toBe(true);
  });

  it("after 5 viewed: viewed/reported items are excluded (skipped ones are not) and the first quiz reviews a viewed item", async () => {
    const first = itemCards(await getFeed(goalId)).map((c) => c.id);
    for (const id of first.slice(0, 5)) await interact(id, "view");
    await interact(first[5], "skip"); // fast flipping with Next posts skip: only a ranking signal, never hides the card
    await interact(first[6], "report");
    const excluded = new Set([...first.slice(0, 5), first[6]]);

    const cards = await getFeed(goalId);
    const ids = itemCards(cards).map((c) => c.id);
    expect(ids.some((id) => excluded.has(id))).toBe(false);
    expect(ids).toHaveLength(20);
    const quiz = cards.find((c) => c.kind === "quiz");
    if (quiz?.kind === "quiz") expect(first.slice(0, 5)).toContain(quiz.itemId);
    else throw new Error("expected a review quiz");
    expect(cards.at(-1)).toMatchObject({ kind: "session_end", viewed: 20 });
  });

  it("hybridSearch finds by keyword and drops weak vector-only hits", async () => {
    expect((await hybridSearch(goalId, `kw${TAG}`))[0].title).toContain(`kw${TAG}`);
    expect((await hybridSearch(null, `kw${TAG}`))[0].title).toContain(`kw${TAG}`);
    expect(await hybridSearch(goalId, `nomatch${TAG}`)).toEqual([]);
  });

  it("topicStats: curriculum order, item counts, distinct viewed, mastery rises with got_it", async () => {
    const [{ topics }] = await q<{ topics: { name: string; order: number }[] }>(`SELECT topics FROM goals WHERE id = $1`, [goalId]);
    const before = await topicStats(goalId, topics);
    expect(before.map((t) => t.name)).toEqual(TOPICS);
    expect(before.every((t) => t.items === 10 && t.order === TOPICS.indexOf(t.name))).toBe(true);
    expect(before.reduce((n, t) => n + t.viewed, 0)).toBe(5); // the 5 views from the test above
    const [seen] = before.filter((t) => t.viewed > 0);
    const [item] = await q<{ item_id: string }>(`SELECT item_id FROM goal_items WHERE goal_id = $1 AND topic = $2 LIMIT 1`, [goalId, seen.name]);
    for (let i = 0; i < 3; i++) await interact(item.item_id, "got_it");
    const after = (await topicStats(goalId, topics)).find((t) => t.name === seen.name)!;
    expect(after.mastery).toBeGreaterThan(seen.mastery);
    expect(Object.keys(after).sort()).toEqual(["items", "mastery", "name", "order", "viewed"]);
  });
});
