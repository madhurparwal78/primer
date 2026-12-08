import { describe, it, expect } from "vitest";
import { finalizeQuestions, interviewPrompt, MIN_BEHAVIORAL, questionRounds, requiredCategories } from "@/lib/interview";
import { getBlueprint } from "@/lib/blueprints";
import { FUNDAMENTALS, genPrompt } from "@/lib/question-gen";

const ctx = { topics: [{ name: "Java" }, { name: "DBMS and SQL" }], resume: null, job: "Graduate Engineer Trainee. Java and SQL.", level: "beginner" as const, sources: [] };

describe("interview questions for job goals", () => {
  it("freshers get >= 3 HR/motivation/project questions even when the model wrote none", () => {
    const f = finalizeQuestions([], requiredCategories("beginner", ctx.job, null), { ...ctx, careerLevel: "fresher" }, MIN_BEHAVIORAL);
    const beh = f.filter((x) => x.category === "behavioral").map((x) => x.question);
    expect(beh.length).toBeGreaterThanOrEqual(3);
    expect(beh).toEqual(expect.arrayContaining(["Tell me about yourself.", "Why do you want to join this company?"]));
    expect(beh.some((x) => /project/i.test(x))).toBe(true);
  });

  it("mid+ get >= 3 STAR behavioral questions, and a 25-question cap keeps them", () => {
    const f = finalizeQuestions([], ["technical", "behavioral", "role"], { ...ctx, careerLevel: "senior" }, MIN_BEHAVIORAL);
    const beh = f.filter((x) => x.category === "behavioral");
    expect(beh.length).toBeGreaterThanOrEqual(3);
    expect(beh.every((x) => /^Tell me about a (time|project)/.test(x.question))).toBe(true);
    const many = Array.from({ length: 40 }, (_, i) => ({ ...f[0], category: "technical" as const, question: `Q${i} about Java?` }));
    expect(finalizeQuestions(many, ["technical", "behavioral", "role"], { ...ctx, careerLevel: "senior" }, MIN_BEHAVIORAL)
      .filter((x) => x.category === "behavioral").length).toBeGreaterThanOrEqual(3);
  });

  it("the prompt covers the blueprint's rounds (not the aptitude test, which is generated deterministically)", () => {
    const rounds = questionRounds(getBlueprint("software", "fresher", "india"));
    expect(rounds.map((r) => r.id)).not.toContain("aptitude");
    const tech = interviewPrompt("tech", { ...ctx, title: "Prepare for: GET", categories: ["technical", "role"], n: 12, rounds, careerLevel: "fresher" });
    expect(tech).toContain("Interview rounds to cover");
    expect(tech).toContain("Coding interview [technical]");
    expect(tech).toContain("OOP; DBMS and SQL");
    expect(tech).not.toContain("aptitude test");
    const story = interviewPrompt("story", { ...ctx, title: "Prepare for: GET", categories: ["behavioral"], n: 5, rounds, careerLevel: "fresher" });
    expect(story).toContain("for a fresher: HR");
    expect(story).toContain("HR interview [behavioral]");
    // senior blueprints add system design as a required category
    expect(requiredCategories("intermediate", "Backend role", null, questionRounds(getBlueprint("software", "mid", "global")))).toContain("system_design");
  });

  it("question-gen asks concept MCQs for CS fundamentals / DSA items", () => {
    expect(FUNDAMENTALS.test("Linked lists, stacks and queues")).toBe(true);
    expect(FUNDAMENTALS.test("DBMS and SQL")).toBe(true);
    expect(FUNDAMENTALS.test("Company research")).toBe(false);
    const p = genPrompt([{ id: "x", title: "Hash tables", text: "A hash table maps keys to buckets." }], true);
    expect(p.startsWith("[[QUESTIONS n=1]]")).toBe(true);
    expect(p).toContain("time complexity");
    expect(genPrompt([{ id: "x", title: "t", text: "x" }])).not.toContain("time complexity");
  });
});
