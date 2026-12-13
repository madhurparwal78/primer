import { describe, it, expect } from "vitest";
import { rankAndArrange, interleave, masteryOf, lessonSlot, withAnimations } from "@/lib/feed";
import type { Animation, ContentType, FeedCandidate, FeedCard } from "@/lib/types";

const cand = (id: string, type: ContentType, relevance: number, extra: Partial<FeedCandidate> = {}): FeedCandidate => ({
  id, type, title: id, summary: "", url: `https://${id}.test/a`, externalId: null, source: "t",
  topic: null, difficulty: null, quality: 0.5, curated: false, relevance, publishedAt: null,
  about: null, learn: null, keyPoints: [], flow: null, role: null, ...extra,
});

function seeded(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
}

type ItemCard = Extract<FeedCard, { kind: "item" }>;
type QuizCard = Extract<FeedCard, { kind: "quiz" }>;
const items = (n: number): ItemCard[] => Array.from({ length: n }, (_, i) => ({ kind: "item", item: cand(`i${i}`, "article", 0.5), score: 0 }));
const quizzes = (n: number): QuizCard[] =>
  Array.from({ length: n }, (_, i) => ({ kind: "quiz", quizId: `q${i}`, itemId: `i${i}`, question: "?", choices: ["a", "b"] }));

describe("rankAndArrange", () => {
  const pool = Array.from({ length: 30 }, (_, i) => cand(`c${i}`, (["paper", "video", "news"] as const)[i % 3], 1 - i / 30));

  it("is deterministic for the same rng seed", () => {
    const a = rankAndArrange(pool, {}, { rng: seeded(42), size: 10 }).map((c) => c.id);
    const b = rankAndArrange(pool, {}, { rng: seeded(42), size: 10 }).map((c) => c.id);
    expect(a).toEqual(b);
    expect(a).toHaveLength(10);
  });

  it("fills round(size*exploreRate) slots from outside the top ranks", () => {
    const same = Array.from({ length: 30 }, (_, i) => cand(`s${i}`, "article", 1 - i / 30));
    const top8 = new Set(same.slice(0, 8).map((c) => c.id));
    const out = rankAndArrange(same, {}, { rng: seeded(1), size: 10, exploreRate: 0.2 });
    expect(out.filter((c) => !top8.has(c.id))).toHaveLength(2);
    const noExplore = rankAndArrange(same, {}, { rng: seeded(1), size: 10, exploreRate: 0 });
    expect(noExplore.map((c) => c.id)).toEqual(same.slice(0, 10).map((c) => c.id));
  });

  it("never puts 3 of the same type in a row when avoidable", () => {
    const skewed = [
      ...Array.from({ length: 6 }, (_, i) => cand(`p${i}`, "paper", 0.9)),
      ...Array.from({ length: 3 }, (_, i) => cand(`v${i}`, "video", 0.1)),
    ];
    const out = rankAndArrange(skewed, {}, { rng: seeded(7), size: 9, exploreRate: 0 });
    for (let i = 2; i < out.length; i++) {
      expect(out[i].type === out[i - 1].type && out[i].type === out[i - 2].type).toBe(false);
    }
  });

  it("allows runs only when unavoidable", () => {
    const out = rankAndArrange([cand("a", "paper", 1), cand("b", "paper", 1), cand("c", "paper", 1)], {}, { rng: seeded(1), size: 3 });
    expect(out).toHaveLength(3);
  });

  it("boosts curated items above otherwise-equal ones", () => {
    const out = rankAndArrange([cand("plain", "resource", 0.6), cand("cur", "resource", 0.6, { curated: true })], {}, { rng: seeded(1), size: 2 });
    expect(out[0].id).toBe("cur");
  });

  it("uses type affinity", () => {
    const out = rankAndArrange([cand("a", "article", 0.6), cand("v", "video", 0.6)], { video: 1, article: 0 }, { rng: seeded(1), size: 1, exploreRate: 0 });
    expect(out[0].id).toBe("v");
  });
});

describe("rankAndArrange topic runs (property)", () => {
  const longestRun = (out: FeedCandidate[]) => out.reduce((m, c, i) => {
    let n = 1;
    while (i - n >= 0 && out[i - n].topic === c.topic) n++;
    return Math.max(m, n);
  }, 0);

  it("never serves more than 3 cards of one topic in a row when every topic has enough cards (200 random pools/seeds)", () => {
    const types = ["article", "video", "paper", "news", "resource"] as const;
    for (let seed = 1; seed <= 200; seed++) {
      const r = seeded(seed);
      const topics = ["A", "B", "C"].slice(0, 2 + Math.floor(r() * 2));
      const pool = Array.from({ length: 45 }, (_, i) => cand(`p${seed}-${i}`, types[Math.floor(r() * types.length)], r(), {
        topic: topics[i % topics.length], curated: r() < 0.3, keyPoints: r() < 0.3 ? ["k"] : [], role: r() < 0.5 ? "concept" : "example",
        url: `https://d${i % 15}.test/${i}`,
      }));
      const out = rankAndArrange(pool, {}, { rng: seeded(seed * 7), size: 20, topicOrder: topics });
      expect(longestRun(out), `seed ${seed}: ${out.map((c) => c.topic).join("")}`).toBeLessThanOrEqual(3);
    }
  });
});

describe("rankAndArrange RAG features", () => {
  it("boosts weak topics via mastery", () => {
    const cs = [cand("strong", "article", 0.6, { topic: "A" }), cand("weak", "article", 0.6, { topic: "B" })];
    const out = rankAndArrange(cs, {}, { rng: seeded(1), size: 1, exploreRate: 0, mastery: { A: 1, B: 0 } });
    expect(out.map((c) => c.id)).toEqual(["weak"]);
  });

  it("masteryOf combines exposure and smoothed quiz accuracy", () => {
    expect(masteryOf({ views: 0, correct: 0, wrong: 0 })).toBe(0);
    expect(masteryOf({ views: 20, correct: 8, wrong: 0 })).toBeCloseTo(0.9);
    expect(masteryOf({ views: 20, correct: 0, wrong: 8 })).toBeCloseTo(0.1);
  });

  it("balances topics and groups them into lesson blocks in curriculum order", () => {
    const cs = [
      ...Array.from({ length: 6 }, (_, i) => cand(`b${i}`, "article", 0.9, { topic: "B" })),
      ...Array.from({ length: 6 }, (_, i) => cand(`a${i}`, "video", 0.5, { topic: "A" })),
    ];
    const out = rankAndArrange(cs, {}, { rng: seeded(1), size: 6, exploreRate: 0, topicOrder: ["A", "B"] });
    expect(out.map((c) => c.topic)).toEqual(["A", "A", "A", "B", "B", "B"]);
  });

  it("MMR over embeddings avoids near-duplicate cards", () => {
    const cs = [cand("x1", "article", 0.9), cand("x2", "article", 0.89), cand("y", "article", 0.6)];
    const embeddings = new Map([["x1", [1, 0]], ["x2", [1, 0.01]], ["y", [0, 1]]]);
    const out = rankAndArrange(cs, {}, { rng: seeded(1), size: 2, exploreRate: 0, embeddings });
    expect(out.map((c) => c.id).sort()).toEqual(["x1", "y"]);
  });
});

describe("bite-size feed rules", () => {
  it("got_it / not_yet weigh exactly like quiz_correct / quiz_wrong", () => {
    expect(masteryOf({ views: 20, correct: 0, wrong: 0, gotIt: 8 })).toBe(masteryOf({ views: 20, correct: 8, wrong: 0 }));
    expect(masteryOf({ views: 20, correct: 0, wrong: 0, notYet: 8 })).toBe(masteryOf({ views: 20, correct: 0, wrong: 8 }));
    expect(masteryOf({ views: 20, correct: 2, wrong: 1, gotIt: 3, notYet: 1 })).toBe(masteryOf({ views: 20, correct: 5, wrong: 2 }));
  });

  it("caps curated cards to at most 1 in every 4 and spaces them out", () => {
    const cs = [
      ...Array.from({ length: 12 }, (_, i) => cand(`c${i}`, "resource", 0.95, { curated: true, topic: "T" })),
      ...Array.from({ length: 12 }, (_, i) => cand(`n${i}`, (["paper", "video", "article"] as const)[i % 3], 0.5, { topic: "T" })),
    ];
    for (const exploreRate of [0, 0.5]) {
      const out = rankAndArrange(cs, {}, { rng: seeded(3), size: 12, exploreRate });
      expect(out).toHaveLength(12);
      for (let i = 0; i < out.length; i++) {
        const window = out.slice(Math.max(0, i - 3), i + 1);
        expect(window.filter((c) => c.curated).length).toBeLessThanOrEqual(1);
      }
      expect(out.filter((c) => c.curated)).toHaveLength(3);
    }
  });

  it("falls back to curated cards when nothing else is left (never an empty feed)", () => {
    const out = rankAndArrange([cand("a", "resource", 0.9, { curated: true }), cand("b", "resource", 0.8, { curated: true })], {}, { rng: seeded(1), size: 5 });
    expect(out).toHaveLength(2);
  });

  it("trusted explainer videos get a small bonus", () => {
    const out = rankAndArrange([cand("yt", "video", 0.6, { source: "youtube" }), cand("ex", "video", 0.6, { source: "youtube:explainer" })], {}, { rng: seeded(1), size: 1, exploreRate: 0 });
    expect(out[0].id).toBe("ex");
  });

  it("items with key points get a small bonus", () => {
    const out = rankAndArrange([cand("plain", "article", 0.6), cand("kp", "article", 0.6, { keyPoints: ["x"] })], {}, { rng: seeded(1), size: 1, exploreRate: 0 });
    expect(out[0].id).toBe("kp");
  });
});

describe("interleave", () => {
  it("inserts a quiz after every 5 items and ends the session after size", () => {
    const out = interleave(items(30), quizzes(10), 5, 20);
    expect(out.filter((c) => c.kind === "item")).toHaveLength(20);
    expect(out.map((c) => c.kind).slice(0, 7)).toEqual(["item", "item", "item", "item", "item", "quiz", "item"]);
    expect(out.filter((c) => c.kind === "quiz")).toHaveLength(4);
    expect(out.at(-1)).toEqual({ kind: "session_end", viewed: 20, quizzed: 4 });
  });

  it("emits no quiz cards when there are no quizzes", () => {
    const out = interleave(items(12), [], 5, 20);
    expect(out.some((c) => c.kind === "quiz")).toBe(false);
    expect(out.at(-1)).toEqual({ kind: "session_end", viewed: 12, quizzed: 0 });
  });
});

describe("lesson-shaped sessions", () => {
  const T = (id: string, extra: Partial<FeedCandidate>) => cand(id, "article", 0.5, { topic: "T", ...extra });
  it("lessonSlot: concept → visual (video / flow) → example → deep → news, with type fallbacks", () => {
    expect([
      T("c", { role: "concept" }), T("f", { role: "concept", flow: ["a", "b", "c"] }), cand("v", "video", 0.5), T("e", { role: "example" }),
      T("d", { role: "deep" }), cand("n", "news", 0.5), cand("p", "paper", 0.5), T("x", {}),
    ].map(lessonSlot)).toEqual([0, 1, 1, 2, 3, 4, 3, 0]);
    expect(lessonSlot(T("pr", { type: "practice", role: "concept" }))).toBe(2.5); // practice: after the example
  });

  it("a topic's lesson card opens its block, even when it ranks below the other cards", () => {
    const pool = [
      T("res", { type: "resource", curated: true, role: "concept", relevance: 0.95, url: "https://a.example/1" }),
      cand("news", "news", 0.9, { topic: "T", url: "https://b.example/2" }),
      T("lesson", { type: "lesson", relevance: 0.6, keyPoints: ["a", "b"], url: "https://c.example/3" }),
    ];
    const out = rankAndArrange(pool, {}, { rng: seeded(1), size: 3, exploreRate: 0, topicOrder: ["T"] });
    expect(out).toHaveLength(3);
    expect(out[0].id).toBe("lesson");
  });

  it("practice: at most 1 per topic block, only clearly relevant, placed after the example card", () => {
    const pool = [
      T("c1", { role: "concept", relevance: 0.9 }), T("e1", { role: "example", relevance: 0.8 }), T("d1", { role: "deep", relevance: 0.7 }),
      T("p1", { type: "practice", relevance: 0.85 }), T("p2", { type: "practice", relevance: 0.84 }),
      cand("u1", "article", 0.9, { topic: "U", role: "concept" }), cand("pu", "practice", 0.45, { topic: "U" }), // below REL.VEC
    ];
    for (const seed of [1, 2, 3]) {
      const out = rankAndArrange(pool, {}, { rng: seeded(seed), size: 7, exploreRate: 0.5, topicOrder: ["T", "U"] });
      const ids = out.map((c) => c.id);
      expect(ids.filter((id) => id.startsWith("p"))).toEqual(["p1"]);
      expect(ids.indexOf("p1")).toBeGreaterThan(ids.indexOf("e1"));
      expect(ids.indexOf("p1")).toBeLessThan(ids.indexOf("d1"));
    }
  });

  it("orders each topic block concept → visual → example → deep → news, blocks in curriculum order", () => {
    const cs = [
      cand("n1", "news", 0.9, { topic: "B" }), T("e1", { role: "example", relevance: 0.9 }), cand("v1", "video", 0.9, { topic: "T" }),
      T("d1", { role: "deep", relevance: 0.9 }), T("c1", { role: "concept", relevance: 0.1 }), cand("c2", "paper", 0.2, { topic: "B", role: "concept" }),
    ];
    const out = rankAndArrange(cs, {}, { rng: seeded(1), size: 6, exploreRate: 0, topicOrder: ["T", "B"] });
    // at most 3 cards of one topic in a row: T's lesson is served as [c1 v1 e1], then B's, then the rest of T
    expect(out.map((c) => c.id)).toEqual(["c1", "v1", "e1", "c2", "n1", "d1"]);
  });

  it("keeps the curated 1-in-4 cap and type diversity inside lesson blocks", () => {
    const cs = [
      ...Array.from({ length: 6 }, (_, i) => cand(`p${i}`, "paper", 0.9, { topic: "T", role: "deep" })),
      ...Array.from({ length: 3 }, (_, i) => cand(`v${i}`, "video", 0.1, { topic: "T" })),
      ...Array.from({ length: 4 }, (_, i) => cand(`r${i}`, "resource", 0.95, { topic: "T", curated: true, role: "concept" })),
    ];
    const out = rankAndArrange(cs, {}, { rng: seeded(2), size: 12, exploreRate: 0 });
    for (let i = 2; i < out.length; i++) expect(out[i].type === out[i - 1].type && out[i].type === out[i - 2].type).toBe(false);
    for (let i = 0; i < out.length; i++) expect(out.slice(Math.max(0, i - 3), i + 1).filter((c) => c.curated).length).toBeLessThanOrEqual(1);
  });

  const scene = { title: "s", elements: [{ id: "a", type: "text" as const, text: "t", x: 1, y: 1 }], steps: [{ caption: "c", show: ["a"] }] };
  const anim = (topic: string): Animation => ({ id: `anim-${topic}`, topic, title: topic, scene, videoUrl: null });
  const card = (c: FeedCandidate): Extract<FeedCard, { kind: "item" }> => ({ kind: "item", item: c, score: 0 });

  it("puts a topic's animation in its visual slot (after the concept cards), or after an all-concept block", () => {
    const items = [T("c1", { role: "concept" }), T("c2", { role: "concept" }), cand("v", "video", 0.5, { topic: "T" }),
      cand("b1", "article", 0.5, { topic: "B", role: "concept" }), cand("b2", "article", 0.5, { topic: "B", role: "concept" })].map(card);
    const out = withAnimations(items, [anim("T"), anim("B"), anim("Z")]);
    expect(out.map((c) => (c.kind === "item" ? c.item.id : c.animation.id))).toEqual(["c1", "c2", "anim-T", "v", "b1", "b2", "anim-B"]);
  });

  it("quizzes at the end of each topic block (retrieval practice), animations don't count as viewed", () => {
    const items = [...["a1", "a2", "a3"].map((id) => T(id, { topic: "A" })), ...["b1", "b2"].map((id) => T(id, { topic: "B" }))].map(card);
    const quizzes = ["a1", "b1"].map((itemId) => ({ kind: "quiz" as const, quizId: `q-${itemId}`, itemId, question: "?", choices: ["x", "y"] }));
    const out = interleave(withAnimations(items, [anim("A")]), quizzes, 5, 20);
    expect(out.map((c) => (c.kind === "item" ? c.item.id : c.kind === "quiz" ? c.quizId : c.kind))).toEqual(
      ["a1", "a2", "a3", "animation", "q-a1", "b1", "b2", "q-b1", "session_end"],
    );
    expect(out.at(-1)).toEqual({ kind: "session_end", viewed: 5, quizzed: 2 });
  });
});
