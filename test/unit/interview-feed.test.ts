import { describe, it, expect } from "vitest";
import { interleave, interviewFirst, offRole, roleRelevant, SPECIALTIES, withAnimations, withQuestions } from "@/lib/feed";
import { cosine, embed } from "@/lib/embed";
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
      "qb",                                                            // a behavioral question between blocks, not at the end
      "q-b-concept", "b-concept", "b-curated",                          // B: no question for B → recall quiz leads
      "q-old-item",                                                    // due review of an earlier item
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

const q2 = (id: string, category: InterviewQuestion["category"], topic: string, text = `${id}?`): InterviewQuestion => ({
  id, category, topic, question: text, lookingFor: [], answerOutline: [], followUps: [], difficulty: "intermediate", sources: [],
});

describe("interview-first: question types spread across the session", () => {
  const sdItems = [
    item("c1", "Caching and databases", "resource", { curated: true }), item("c2", "Caching and databases", "article", { role: "deep" }),
    item("k1", "Queues and async processing", "article", { role: "concept" }),
    item("t1", "Go", "article", { role: "concept" }),
  ];
  const qs = [
    q2("sd1", "system_design", "System design", "Design a URL shortener. Where would caching help?"),
    q2("sd2", "system_design", "System design", "Design a notification service for 10M users."),
    q2("b1", "behavioral", "Behavioral"), q2("b2", "behavioral", "Behavioral"), q2("r1", "resume", "Your resume"), q2("ro1", "role", "Role and company"),
    q2("go1", "technical", "Go"),
  ];

  it("system design questions join their topic's block and are followed by a concept card; stories come early", () => {
    const out = ids(interviewFirst(sdItems, [], [], qs, 20, 8));
    // caching question leads the caching block, followed by its best card (promoted: the block has no plain concept card)
    expect(out.slice(0, 2)).toEqual(["sd1", "c1"]);
    // a behavioral question right after the first block, not bunched at the end
    expect(out.indexOf("b1")).toBeLessThan(out.indexOf("k1"));
    // loose questions rotate behavioral → resume → system design, one after each block
    expect(out.indexOf("r1")).toBeLessThan(out.indexOf("t1"));
    expect(out.indexOf("sd2")).toBe(out.indexOf("t1") + 1);
    const types = out.filter((x) => qs.some((y) => y.id === x)).map((x) => qs.find((y) => y.id === x)!.category);
    expect(types.slice(0, 4)).toContain("behavioral");
    expect(new Set(types).size).toBeGreaterThanOrEqual(4);
  });

  it("keeps room for behavioral/resume questions even when topic questions could fill the cap", () => {
    const many = [...Array.from({ length: 10 }, (_, i) => q2(`go${i}`, "technical", "Go")), q2("b1", "behavioral", "Behavioral"), q2("r1", "resume", "Your resume")];
    const out = ids(interviewFirst([item("t1", "Go", "article", { role: "concept" })], [], [], many, 20, 4));
    expect(out.filter((x) => x.startsWith("go"))).toHaveLength(2);
    expect(out).toEqual(expect.arrayContaining(["b1", "r1"]));
  });
});

describe("role-relevance gate (job goals)", () => {
  const backend = { title: "Prepare for: Backend Engineer, Payments", job: "Backend Engineer, Payments\nBuild payment APIs in Go and PostgreSQL. Ledgers, idempotency, reconciliation. You will work with the frontend team." };
  const frontend = { title: "Prepare for: Frontend Developer", job: "Frontend Developer\nReact, TypeScript and CSS. Build accessible UI with React." };

  // One title per specialisation (each matches only its own entry).
  const SAMPLE: Record<string, string> = {
    frontend: "Front end interview preparation", backend: "Back-end interview questions", mobile: "Android interview questions",
    "accounting software": "Open-source accounting software tour", "game development": "Unreal Engine basics", embedded: "Firmware for microcontrollers",
    "visual design": "Figma for beginners",
  };
  const neutral = { title: "Prepare for: Data Engineer", job: "Data Engineer\nBuild batch pipelines in Python and SQL." };

  it("every specialisation contradicts a role unless the role names it (title, or twice in the job text)", () => {
    expect(Object.keys(SAMPLE).sort()).toEqual(SPECIALTIES.map(([name]) => name).sort());
    for (const [name, title] of Object.entries(SAMPLE)) {
      expect(offRole(title, neutral), title).toBe(name);
      expect(offRole(title, { ...neutral, title: `Prepare for: ${title}` }), title).toBeNull();
      expect(offRole(title, { ...neutral, job: `${neutral.job}\nYou will work with the ${title} team.` }), title).toBe(name); // mentioned once
      expect(offRole(title, { ...neutral, job: `${neutral.job}\n${title}.\nMore ${title}.` }), title).toBeNull();
    }
    expect(offRole("Designing idempotent payment APIs", backend)).toBeNull(); // no specialisation at all
    // Mentions are counted per sentence/line, not per matching word.
    expect(offRole("Arduino projects", { ...neutral, job: `${neutral.job}\nSome embedded firmware on microcontrollers.` })).toBe("embedded");
    expect(offRole("Arduino projects", { ...neutral, job: `${neutral.job}\nSome embedded work.\nFirmware updates too.` })).toBeNull();
    expect(offRole("Front end interview preparation", backend)).toBe("frontend"); // backend job says "frontend team" once
  });

  it("drops non-curated items far from the job description (embedding similarity)", async () => {
    const [jd, near, far] = await embed([`${backend.title} ${backend.job}`, "Payment APIs: idempotency keys and ledgers in PostgreSQL", "Medieval tapestry weaving techniques"]);
    const sim = (v: number[]) => cosine(jd, v);
    expect(roleRelevant({ title: "Payment APIs: idempotency keys", curated: false, jdSim: sim(near) }, backend)).toBe(true);
    expect(roleRelevant({ title: "Medieval tapestry weaving", curated: false, jdSim: sim(far) }, backend)).toBe(false);
    expect(roleRelevant({ title: "system-design-primer: Caching", curated: true, jdSim: sim(far) }, backend)).toBe(true); // bare titles
    expect(roleRelevant({ title: SAMPLE["accounting software"], curated: true, jdSim: 0.9 }, backend)).toBe(false); // off-role beats similarity
    expect(roleRelevant({ title: "Front end interview preparation", curated: true, jdSim: null }, backend)).toBe(false);
  });
});
