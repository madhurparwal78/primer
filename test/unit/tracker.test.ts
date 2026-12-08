import { describe, it, expect } from "vitest";
import { grade, pickQuestions, publicQuestions, type StoredQuestion } from "@/lib/tests";
import { goalProgress } from "@/lib/dashboard";
import { genPrompt, groundGenerated } from "@/lib/question-gen";
import { fitScore } from "@/lib/jobsearch/search";
import { canonSkill, listingSkills } from "@/lib/skills";
import { scoreBullet } from "@/components/bullet-coach";
import { scoreBullet as libScoreBullet } from "@/lib/bullet-coach";
import { REACT_JOB, REACT_RESUME, NURSE_JOB } from "../fixtures/fit";
import { RESUME } from "./resume.test";

const seq = (xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };

describe("tests: drawing and grading", () => {
  const pool = [
    ...["a1", "a2", "a3", "a4"].map((id) => ({ id, topic: "A" })),
    ...["b1", "b2"].map((id) => ({ id, topic: "B" })),
    ...["c1", "c2", "c3"].map((id) => ({ id, topic: "C" })),
  ];
  it("balanced round-robin across topics, weakest topic first, capped at count", () => {
    const out = pickQuestions(pool, { A: 0.9, B: 0.1, C: 0.5 }, 5, seq([0]));
    expect(out.map((x) => x.topic)).toEqual(["B", "C", "A", "B", "C"]);
    expect(new Set(out.map((x) => x.id)).size).toBe(5);
    expect(pickQuestions(pool, {}, 30).length).toBe(pool.length);
  });

  const qs: StoredQuestion[] = [
    { id: "m1", type: "mcq", prompt: "?", choices: ["x", "y"], topic: "A", source: "quiz", answerIndex: 1, explanation: "y", itemId: "i1" },
    { id: "m2", type: "mcq", prompt: "?", choices: ["x", "y"], topic: "A", source: "generated", answerIndex: 0, explanation: "x", itemId: "i2" },
    { id: "o1", type: "open", prompt: "?", topic: "B", source: "interview", outline: ["step"] },
    { id: "o2", type: "open", prompt: "?", topic: "B", source: "interview", outline: ["step"] },
  ];
  it("grades mcq (1/0), open self-ratings (1/0.5/0), unanswered = 0; per-topic credit", () => {
    const r = grade(qs, [{ questionId: "m1", choiceIndex: 1 }, { questionId: "o1", selfRating: "partly" }, { questionId: "o2", selfRating: "got_it" }]);
    expect(r.graded.map((g) => g.credit)).toEqual([1, 0, 0.5, 1]);
    expect(r.score).toBe(63); // 2.5 / 4
    expect(r.perTopic).toEqual([{ topic: "A", correct: 1, total: 2 }, { topic: "B", correct: 1.5, total: 2 }]);
    expect(grade(qs, []).score).toBe(0);
  });
  it("answers, explanations and outlines are hidden until submitted; itemId never leaves", () => {
    const before = publicQuestions(qs, false);
    for (const x of before) {
      expect(x).not.toHaveProperty("answerIndex");
      expect(x).not.toHaveProperty("explanation");
      expect(x).not.toHaveProperty("outline");
      expect(x).not.toHaveProperty("itemId");
    }
    const after = publicQuestions(grade(qs, [{ questionId: "m1", choiceIndex: 0 }]).graded, true);
    expect(after[0]).toMatchObject({ answerIndex: 1, explanation: "y", choiceIndex: 0, credit: 0 });
    expect(after[2]).toMatchObject({ outline: ["step"], selfRating: null, credit: 0 });
    expect(after[0]).not.toHaveProperty("itemId");
  });
});

describe("generated questions", () => {
  it("keeps only grounded, one per item", () => {
    const items = [{ id: "i0", title: "Paxos", text: "Paxos reaches consensus among replicas using a quorum of acceptors." }];
    expect(genPrompt(items)).toMatch(/^\[\[QUESTIONS n=1\]\]/);
    const out = groundGenerated(items, { items: [
      { index: 0, question: "Paxos needs?", choices: ["quorum", "token", "leaderboard"], answerIndex: 0 },
      { index: 0, question: "Again?", choices: ["quorum", "x"], answerIndex: 0 },
      { index: 5, question: "Nope", choices: ["a", "b"], answerIndex: 0 },
    ] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ itemId: "i0", answerIndex: 0 });
    expect(groundGenerated(items, { items: [{ index: 0, question: "?", choices: ["blockchain", "quorum"], answerIndex: 0 }] })).toEqual([]);
  });
});

describe("dashboard progress", () => {
  it("mean mastery over curriculum topics, next topic = first not mastered", () => {
    const topics = [{ name: "B", order: 1 }, { name: "A", order: 0 }];
    expect(goalProgress(topics, [])).toEqual({ mastery: 0, nextTopic: "A" });
    const strong = { correct: 8, wrong: 0, gotIt: 0, notYet: 0 };
    expect(goalProgress(topics, [{ topic: "A", ...strong }])).toMatchObject({ nextTopic: "B" });
    expect(goalProgress(topics, [{ topic: "A", ...strong }, { topic: "B", ...strong }])).toMatchObject({ nextTopic: null });
  });
  it("bullet coach lives in lib and is re-exported for the UI", () => {
    expect(scoreBullet).toBe(libScoreBullet);
    expect(libScoreBullet("Cut p95 latency 40% by adding a Redis cache")?.label).toBe("Strong");
  });
});

describe("fit score calibration", () => {
  it("strong React resume vs a React frontend job lands 70-90; unrelated job < 20", () => {
    for (const sim of [0.4, 0.5, 0.55]) {
      const s = fitScore(REACT_RESUME, REACT_JOB, sim).score;
      expect(s).toBeGreaterThanOrEqual(70);
      expect(s).toBeLessThanOrEqual(90);
    }
    expect(fitScore(REACT_RESUME, NURSE_JOB, 0.15).score).toBeLessThan(20);
    expect(fitScore(RESUME, REACT_JOB, 0.25).score).toBeLessThan(20); // backend resume vs frontend job
  });
  it("only skill-like terms count: filler words are neither matched nor missing", () => {
    const r = fitScore(REACT_RESUME, REACT_JOB, 0.5);
    for (const filler of ["experience", "production", "customer", "culture", "salary", "teams", "design"]) {
      expect(r.missing).not.toContain(filler);
      expect(r.reasons[0]).not.toMatch(new RegExp(`\\b${filler}\\b`));
    }
    expect(r.reasons[0]).toMatch(/react/);
  });
  it("required weighs more than nice-to-have; the title weighs most; company names are ignored", () => {
    const terms = listingSkills(`${REACT_JOB.title}\n${REACT_JOB.company}\n${REACT_JOB.description}`, REACT_JOB.company);
    const w = (t: string) => terms.find((x) => x.term === t)?.weight;
    expect(w("react")).toBe(1.5);
    expect(w("typescript")).toBe(1);
    expect(w("next.js")).toBe(0.5);
    expect(w("storybook")).toBe(0.5);
    expect(listingSkills("Engineer\nRedis Labs\nWe use Go and Python.", "Redis Labs").map((t) => t.term)).toEqual(["go", "python"]);
    // A missing nice-to-have costs less than a missing requirement.
    const noNext = { ...REACT_RESUME, skills: REACT_RESUME.skills.filter((s) => s !== "Next.js"), summary: "Frontend engineer." };
    const noTs = { ...REACT_RESUME, skills: REACT_RESUME.skills.filter((s) => s !== "TypeScript"), summary: "Frontend engineer.", headline: "Frontend engineer",
      experience: REACT_RESUME.experience.map((e) => ({ ...e, bullets: e.bullets.map((b) => b.replace(/ and TypeScript/, "")) })) };
    expect(fitScore(noNext, REACT_JOB, 0.5).score).toBeGreaterThan(fitScore(noTs, REACT_JOB, 0.5).score);
  });
  it("aliases and resume skill spellings resolve to one skill", () => {
    expect(canonSkill("React.js")).toBe("react");
    expect(canonSkill("Postgres")).toBe("postgresql");
    expect(canonSkill("Golang")).toBe("go");
    expect(listingSkills("Dev\nX\nWe use K8s and ReactJS; Go is a must.", "X").map((t) => t.term).sort()).toEqual(["go", "kubernetes", "react"]);
  });
});
