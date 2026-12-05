import { describe, it, expect } from "vitest";
import {
  REL, clip, groundedPoints, groundedFlow, cleanTopicName, fallbackCard, oneLine, terms, lexicalMatch, isRelevant, normalizeQuality, normalizeLevel, extractiveSummary, groundedQuiz, fanOut, mmr, publicTopics,
} from "@/lib/rag";

describe("normalizeQuality", () => {
  it("maps 1-5 and 1-10 scales to 0..1 and clamps", () => {
    expect(normalizeQuality(0.7)).toBe(0.7);
    expect(normalizeQuality(1)).toBe(1);
    expect(normalizeQuality(4.5)).toBeCloseTo(0.9);
    expect(normalizeQuality(8)).toBeCloseTo(0.8);
    expect(normalizeQuality(42)).toBe(1);
    expect(normalizeQuality(-3)).toBe(0);
    expect(normalizeQuality(Number.NaN)).toBe(0);
  });
  it("falls back to the goal level for unknown difficulty", () => {
    expect(normalizeLevel(" Advanced ", "beginner")).toBe("advanced");
    expect(normalizeLevel("expert", "intermediate")).toBe("intermediate");
    expect(normalizeLevel(undefined, "beginner")).toBe("beginner");
  });
});

describe("extractiveSummary", () => {
  it("returns short text unchanged (whitespace collapsed)", () => {
    expect(extractiveSummary("  Hello   world.\n Bye ")).toBe("Hello world. Bye");
  });
  it("cuts long text back to the last full sentence", () => {
    const text = `${"alpha ".repeat(30).trim()}. ${"beta ".repeat(40).trim()}.`;
    const s = extractiveSummary(text);
    expect(s.endsWith("alpha.")).toBe(true);
    expect(s.split(" ")).toHaveLength(30);
  });
  it("adds an ellipsis when no sentence ends inside the window", () => {
    const s = extractiveSummary("word ".repeat(80));
    expect(s.endsWith("…")).toBe(true);
    expect(s.split(" ")).toHaveLength(50);
  });
});

describe("groundedQuiz", () => {
  const src = "Retrieval augmented generation combines a vector index with a language model.";
  const quiz = { question: "What does RAG combine?", choices: ["A vector index", "A compiler", "A GPU"], answerIndex: 0, explanation: "x" };
  it("keeps a well-formed quiz whose answer appears in the source", () => {
    expect(groundedQuiz(quiz, src)).toMatchObject({ answerIndex: 0, choices: ["A vector index", "A compiler", "A GPU"] });
  });
  it("drops ungrounded answers, duplicate/too few/too many choices and bad indices", () => {
    expect(groundedQuiz({ ...quiz, answerIndex: 1 }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, choices: ["vector index", "Vector Index", "GPU"] }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, choices: ["vector index"] }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, choices: ["vector", "b1", "c1", "d1", "e1", "f1"] }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, answerIndex: 3 }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, answerIndex: 0.5 }, src)).toBeNull();
    expect(groundedQuiz({ ...quiz, choices: ["with about", "b", "c"] }, src)).toBeNull(); // stopwords only
    expect(groundedQuiz(null, src)).toBeNull();
  });
});

describe("hybrid relevance rule", () => {
  const topic = terms("Retrieval Augmented Generation tutorial");
  it("lexical match ignores stopwords and short tokens", () => {
    expect(lexicalMatch(topic, "AR Portal Tutorial")).toBe(false);
    expect(lexicalMatch(topic, "Building retrieval pipelines")).toBe(true);
  });
  it("vector alone needs >= VEC; with a lexical match >= HYBRID_VEC", () => {
    expect(isRelevant(REL.VEC, false)).toBe(true);
    expect(isRelevant(0.45, true)).toBe(true);
    expect(isRelevant(0.45, false)).toBe(false);
    expect(isRelevant(0.41, true)).toBe(false);
  });
});

describe("mmr", () => {
  const items = [
    { id: "a", s: 1.0, v: [1, 0, 0] },
    { id: "a2", s: 0.99, v: [0.999, 0.04, 0] }, // near-duplicate of a
    { id: "b", s: 0.8, v: [0, 1, 0] },
    { id: "c", s: 0.7, v: [0, 0, 1] },
  ];
  const base = { score: (x: (typeof items)[number]) => x.s, vec: (x: (typeof items)[number]) => x.v };
  it("prefers diverse items and drops near-duplicates above `dup`", () => {
    expect(mmr(items, 3, { ...base, lambda: 0.7, dup: REL.DUP }).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
  it("lambda=1 is pure score order", () => {
    expect(mmr(items, 4, { ...base, lambda: 1 }).map((x) => x.id)).toEqual(["a", "a2", "b", "c"]);
  });
  it("`allow` is soft: respected while possible, ignored when nothing else is left", () => {
    const out = mmr(items, 4, { ...base, lambda: 1, allow: (x) => x.id !== "a2" });
    expect(out.map((x) => x.id)).toEqual(["a", "b", "c", "a2"]);
  });
});

describe("fanOut", () => {
  const topics = [{ name: "T1", phrases: ["p1", "p2"] }, { name: "T2", phrases: ["p3"] }];
  it("sends every phrase to every enabled connector", () => {
    const qs = fanOut(topics, ["arxiv", "hn", "youtube"], 12);
    for (const source of ["arxiv", "hn", "youtube"] as const) {
      expect(qs.filter((x) => x.source === source).map((x) => x.q).sort()).toEqual(["p1", "p2", "p3"]);
    }
    expect(qs.find((x) => x.q === "p3")?.topic).toBe("T2");
  });
  it("per-connector cap interleaves topics so none is starved", () => {
    const qs = fanOut(topics, ["arxiv", "hn"], 2);
    expect(qs.filter((x) => x.source === "hn").map((x) => x.topic)).toEqual(["T1", "T2"]);
    expect(qs).toHaveLength(4);
  });
});

it("publicTopics strips embeddings", () => {
  expect(publicTopics([{ name: "a", order: 0, phrases: ["x"], embedding: [1, 2] }])).toEqual([{ name: "a", order: 0, phrases: ["x"] }]);
});

import { groundedSummary } from "@/lib/rag";
describe("groundedSummary", () => {
  const src = "Neural Network Diffusion: we generate neural network parameters with a latent diffusion model trained on checkpoints.";
  it("accepts a summary of the item's own text", () => {
    expect(groundedSummary("Generates neural network parameters using a latent diffusion model trained on checkpoints.", src)).toBe(true);
  });
  it("rejects a summary that belongs to another item", () => {
    expect(groundedSummary("DIRE detects diffusion-generated images by measuring reconstruction error with pretrained models, working for unseen generators.", src)).toBe(false);
  });
});

describe("bite-size card text", () => {
  const src = "Vector databases store embeddings. HNSW builds a layered proximity graph for fast search.";
  it("keeps only key points grounded in the source, one line, <=160 chars, max 4", () => {
    const pts = groundedPoints(
      ["HNSW builds a layered graph", "Kubernetes schedules pods", "", `Embeddings ${"stored ".repeat(40)}`, "graph", "store", "search", "proximity"],
      src,
    );
    expect(pts[0]).toBe("HNSW builds a layered graph");
    expect(pts).not.toContain("Kubernetes schedules pods");
    expect(pts.every((p) => p.length <= 160 && !p.includes("\n"))).toBe(true);
    expect(pts).toHaveLength(4);
    expect(groundedPoints("not an array", src)).toEqual([]);
  });
  it("fallback card: about = first sentence (<=140), up to 2 sentence key points, learn null", () => {
    expect(fallbackCard(`${src} Third sentence here.`)).toEqual({
      about: "Vector databases store embeddings.",
      learn: null,
      keyPoints: ["Vector databases store embeddings.", "HNSW builds a layered proximity graph for fast search."],
    });
    const long = fallbackCard("word ".repeat(100));
    expect(long.about!.length).toBeLessThanOrEqual(140);
    expect(long.keyPoints).toHaveLength(1);
    expect(fallbackCard("")).toEqual({ about: null, learn: null, keyPoints: [] });
  });
  it("oneLine drops empty values and collapses lines; clip cuts at a word boundary", () => {
    expect(oneLine("  ")).toBeNull();
    expect(oneLine(undefined)).toBeNull();
    expect(oneLine("Build\n a RAG app")).toBe("Build a RAG app");
    expect(clip("alpha beta gamma", 12)).toBe("alpha beta…");
  });
});

describe("flow + topic names", () => {
  const src = "Feed the starter flour and water. Wait until it doubles. Mix it into the dough and bake.";
  it("keeps 3-6 grounded steps (<=90 chars), else null", () => {
    expect(groundedFlow(["Feed the starter", "Wait until it doubles", "Fly to Mars", "Mix into the dough", "Bake"], src))
      .toEqual(["Feed the starter", "Wait until it doubles", "Mix into the dough", "Bake"]);
    expect(groundedFlow(["Feed the starter", "Fly to Mars", "Call a friend"], src)).toBeNull();
    expect(groundedFlow(null, src)).toBeNull();
    expect(groundedFlow(Array(8).fill(`starter ${"x".repeat(120)}`), src)!.every((s) => s.length <= 90)).toBe(true);
    expect(groundedFlow(Array(8).fill("starter"), src)).toHaveLength(6);
  });
  it("cleans small-model topic names", () => {
    expect(cleanTopicName(" K:ubernetes  basics. ")).toBe("Kubernetes basics");
    expect(cleanTopicName("- C++ ")).toBe("C++");
    expect(cleanTopicName("Interview questions:")).toBe("Interview questions");
    expect(cleanTopicName("History: Rome")).toBe("History: Rome");
  });
});
