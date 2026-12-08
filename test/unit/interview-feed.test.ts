import { describe, it, expect } from "vitest";
import { interleave, interviewFirst, withAnimations, withQuestions } from "@/lib/feed";
import type { Animation, ContentType, FeedCandidate, FeedCard, InterviewQuestion } from "@/lib/types";

type ItemCard = Extract<FeedCard, { kind: "item" }>;
type QuizCard = Extract<FeedCard, { kind: "quiz" }>;
const item = (id: string, topic: string, type: ContentType, extra: Partial<FeedCandidate> = {}): ItemCard => ({
  kind: "item", score: 0,
  item: {
    id, type, title: id, summary: "", url: `https://${id}.test/a`, externalId: null, source: "t", topic, difficulty: null, quality: 0.5,
    curated: false, relevance: 0.5, publishedAt: null, about: null, learn: null, keyPoints: [], flow: null, role: null, ...extra,
  },
});
const quiz = (itemId: string): QuizCard => ({ kind: "quiz", quizId: `q-${itemId}`, itemId, question: "?", choices: ["a", "b"] });
const question = (id: string, topic: string): InterviewQuestion => ({
  id, category: topic === "Behavioral" ? "behavioral" : "technical", topic, question: `${id}?`, lookingFor: [], answerOutline: [], followUps: [], difficulty: "intermediate", sources: [],
});
const anim = (topic: string): Animation => ({ id: `a-${topic}`, topic, title: topic, scene: { title: topic, elements: [], steps: [] }, videoUrl: null });
const ids = (cards: FeedCard[]) => cards.map((c) =>
  c.kind === "item" ? c.item.id : c.kind === "quiz" ? c.quizId : c.kind === "question" ? c.question.id : c.kind === "animation" ? c.animation.id : c.kind);

// Topic A: a reading card ranked first, a concept, a practice exercise, two more reading cards; topic B: concept + curated.
const ITEMS = [
  item("a-news", "A", "news", { role: "news" }),
  item("a-concept", "A", "article", { role: "concept" }),
  item("a-practice", "A", "practice"),
  item("a-deep", "A", "paper", { role: "deep" }),
  item("a-example", "A", "article", { role: "example" }),
  item("b-concept", "B", "article", { role: "concept" }),
  item("b-curated", "B", "resource", { curated: true, role: "concept" }),
];

describe("interview-first feed (job and interview goals)", () => {
  it("question first → concept → animation → drill → check → at most one reading card per block", () => {
    const out = interviewFirst(ITEMS, [anim("A")], [quiz("a-concept"), quiz("b-concept"), quiz("old-item")], [question("qa", "A"), question("qb", "Behavioral")]);
    expect(ids(out)).toEqual([
      "qa", "a-concept", "a-A", "a-practice", "q-a-concept", "a-news", // A: question, concept, animation, drill, check, 1 reading
      "q-b-concept", "b-concept", "b-curated",                          // B: no question for B → recall quiz leads
      "q-old-item",                                                    // due review of an earlier item
      "qb",                                                            // behavioral after the topic blocks
      "session_end",
    ]);
    expect(out.at(-1)).toEqual({ kind: "session_end", viewed: 5, quizzed: 3 });
  });

  it("caps questions, session size, and never leads with an unrelated card", () => {
    const qs = Array.from({ length: 12 }, (_, i) => question(`q${i}`, i % 2 ? "A" : "Behavioral"));
    const out = interviewFirst(ITEMS, [], [], qs, 20, 4);
    expect(out.filter((c) => c.kind === "question")).toHaveLength(4);
    expect(ids(out).slice(0, 2)).toEqual(["q1", "a-concept"]);
    const small = interviewFirst(ITEMS, [], [], [], 2);
    expect(ids(small)).toEqual(["a-concept", "a-news", "session_end"]);
  });

  it("learning goals keep the lesson order: explanations first, quiz/question after the block", () => {
    const learn = withQuestions(interleave(withAnimations(ITEMS, [anim("A")]), [quiz("a-concept")], 5, 20), [question("qa", "A")]);
    const order = ids(learn);
    expect(order[0]).not.toMatch(/^q/);
    expect(order.indexOf("a-concept")).toBeLessThan(order.indexOf("q-a-concept"));
    expect(order.indexOf("a-concept")).toBeLessThan(order.indexOf("qa"));
    expect(learn.filter((c) => c.kind === "item")).toHaveLength(ITEMS.length); // no reading cap
  });
});
