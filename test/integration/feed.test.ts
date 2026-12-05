process.env.LLM_PROVIDER = "mock";
process.env.EMBED_MODE = "fake";

import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { q, pool, LOCAL_USER } from "@/lib/db";
import { runResearch } from "@/lib/research/pipeline";
import { getFeed } from "@/lib/feed";
import { hybridSearch } from "@/lib/search";
import type { ContentType, FeedCard, RawItem } from "@/lib/types";

const TAG = `zf${Date.now().toString(36)}`;
const TOPICS = [`${TAG}p`, `${TAG}q`, `${TAG}r`];
const TYPES: ContentType[] = ["paper", "video", "article", "news", "resource"];
// Mock plan topics = goal-title words; phrases start with the topic name ⇒ 10 items per topic.
const fetchArxiv = async (query: string): Promise<RawItem[]> => {
  const topic = query.split(" ")[0];
  return Array.from({ length: 10 }, (_, i) => ({
    type: TYPES[i % TYPES.length],
    url: `https://example.test/${TAG}/${topic}/${i}`,
    title: `${topic} item${i}${topic === TOPICS[0] && i === 7 ? ` kw${TAG}` : ""}`,
    text: `${topic} ${topic} lesson about u${i}x u${i}y`,
    source: "fixture",
    publishedAt: new Date().toISOString(),
  }));
};
const none = async (): Promise<RawItem[]> => [];
let goalId = "";

const itemCards = (cards: FeedCard[]) => cards.flatMap((c) => (c.kind === "item" ? [c.item] : []));
const interact = (itemId: string, kind: string) =>
  q(`INSERT INTO interactions (user_id, goal_id, item_id, kind) VALUES ($1, $2, $3, $4)`, [LOCAL_USER, goalId, itemId, kind]);

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  [{ id: goalId }] = await q<{ id: string }>(
    `INSERT INTO goals (user_id, title, level) VALUES ($1, $2, 'beginner') RETURNING id`,
    [LOCAL_USER, TOPICS.join(" ")],
  );
  const [run] = await q<{ id: string }>(`INSERT INTO research_runs (goal_id) VALUES ($1) RETURNING id`, [goalId]);
  await runResearch(run.id, { fetchers: { arxiv: fetchArxiv, hn: none, youtube: none, searxng: none } });
  const [{ status, items_added }] = await q<{ status: string; items_added: number }>(`SELECT * FROM research_runs WHERE id = $1`, [run.id]);
  expect({ status, items_added }).toEqual({ status: "succeeded", items_added: 30 });
});

afterAll(async () => {
  await q(`DELETE FROM goals WHERE id = $1`, [goalId]);
  await q(`DELETE FROM content_items WHERE canonical_url LIKE $1`, [`https://example.test/${TAG}/%`]);
  await pool.end();
});

describe("feed", () => {
  it("returns a topic-balanced session; a first session already quizzes on cards just seen", async () => {
    const cards = await getFeed(goalId);
    const items = itemCards(cards);
    expect(items).toHaveLength(20);
    for (const t of TOPICS) expect(items.slice(0, 6).some((c) => c.topic === t)).toBe(true);
    expect(cards[5].kind).toBe("quiz");
    const recall = cards[5];
    if (recall.kind === "quiz") expect(items.slice(0, 5).map((c) => c.id)).toContain(recall.itemId);
    expect(cards.at(-1)).toMatchObject({ kind: "session_end", viewed: 20, quizzed: 4 });
    expect(Object.keys(items[0])).not.toContain("emb"); // embeddings never leave the server
    expect(items.every((c) => Array.isArray(c.keyPoints) && c.keyPoints.length > 0 && c.about && c.learn?.startsWith("Explain"))).toBe(true);
  });

  it("after 5 viewed: viewed/skipped/reported items are excluded and a quiz follows the 5th card", async () => {
    const first = itemCards(await getFeed(goalId)).map((c) => c.id);
    for (const id of first.slice(0, 5)) await interact(id, "view");
    await interact(first[5], "skip");
    await interact(first[6], "report");
    const excluded = new Set(first.slice(0, 7));

    const cards = await getFeed(goalId);
    const ids = itemCards(cards).map((c) => c.id);
    expect(ids.some((id) => excluded.has(id))).toBe(false);
    expect(ids).toHaveLength(20);
    expect(cards[5].kind).toBe("quiz");
    const quiz = cards[5];
    if (quiz.kind === "quiz") expect(first.slice(0, 5)).toContain(quiz.itemId);
    expect(cards.at(-1)).toMatchObject({ kind: "session_end", viewed: 20, quizzed: 4 });
  });

  it("hybridSearch finds by keyword and drops weak vector-only hits", async () => {
    expect((await hybridSearch(goalId, `kw${TAG}`))[0].title).toContain(`kw${TAG}`);
    expect((await hybridSearch(null, `kw${TAG}`))[0].title).toContain(`kw${TAG}`);
    expect(await hybridSearch(goalId, `nomatch${TAG}`)).toEqual([]);
  });
});
