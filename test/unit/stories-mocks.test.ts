import { describe, it, expect } from "vitest";
import { buildDrafts, coverageOf, StoryPatch } from "@/lib/stories";
import { aggregate, buildRubric, pickQuestions, totalOf, COMPETENCY_QUESTIONS } from "@/lib/mock";
import { buildBrief } from "@/lib/brief";
import { RESUME } from "./resume.test";
import type { Rubric } from "@/lib/types";
import { PLACEHOLDER } from "@/lib/grounding";

const rubric = (n: number, extra: Partial<Rubric> = {}): Rubric => {
  const dims = { structure: n, specifics: n, metrics: n, relevance: n, communication: n };
  return { ...dims, total: totalOf(dims), strengths: [], improve: [], betterAnswer: "", ...extra };
};

describe("story drafts", () => {
  it("drop fabricated results, metrics and unknown competencies; keep resume facts; top up to 4 from bullets", () => {
    const { drafts, dropped } = buildDrafts(RESUME, [{
      title: "Shipped machine learning features", situation: "I worked at Acme.", task: "",
      action: "Shipped machine learning features.", result: "I increased revenue 300% at Google.",
      metrics: ["300% revenue growth"], competencies: ["impact", "heroism"],
    }]);
    expect(drafts[0]).toMatchObject({ action: "Shipped machine learning features. [what did you decide and why?]", result: PLACEHOLDER, task: PLACEHOLDER, metrics: [], competencies: ["impact"], source: "resume_draft" });
    expect(dropped).toBeGreaterThanOrEqual(2);
    expect(drafts.length).toBe(3); // 1 model draft + the 2 unused bullets (Ran Kafka, B-tree); RESUME has only 3 bullets
    expect(JSON.stringify(drafts)).not.toMatch(/Google|300/);
  });
  it("skip drafts with neither a grounded action nor result; cap at 8", () => {
    const fake = { title: "x", action: "Led Netflix to 10x growth.", result: "Won a Nobel." };
    expect(buildDrafts(RESUME, [fake]).drafts.every((d) => !/Netflix|Nobel/.test(JSON.stringify(d)))).toBe(true);
    const many = Array.from({ length: 12 }, () => ({ title: "Ran Kafka", action: "Ran Kafka." }));
    expect(buildDrafts(RESUME, many).drafts).toHaveLength(8);
  });
  it("PATCH schema has no defaults (omitted fields stay untouched)", () => {
    expect(StoryPatch.parse({ title: "x" })).toEqual({ title: "x" });
  });
  it("coverage lists every competency and the gaps", () => {
    const c = coverageOf([{ competencies: ["impact", "conflict"] }, { competencies: ["impact"] }]);
    expect(c.competencies.find((x) => x.name === "impact")?.count).toBe(2);
    expect(c.gaps).toContain("failure");
    expect(c.gaps).not.toContain("conflict");
  });
});

describe("mock interview", () => {
  it("behavioral picks goal questions first, then the least-covered competencies", () => {
    const qs = pickQuestions("behavioral", 4, [{ id: "q1", question: "Tell me about Kafka at Acme." }], [{ competencies: ["ownership", "leadership"] }]);
    expect(qs[0]).toEqual({ question: "Tell me about Kafka at Acme.", questionId: "q1" });
    expect(qs.slice(1).map((x) => x.question)).toEqual([COMPETENCY_QUESTIONS.conflict, COMPETENCY_QUESTIONS.failure, COMPETENCY_QUESTIONS.impact]);
    expect(qs.some((x) => x.question === COMPETENCY_QUESTIONS.ownership)).toBe(false);
    expect(pickQuestions("sales", 6, [], [])).toHaveLength(6);
  });
  it("rubric: clamps 0-5, total 0-100, drops fabricated better-answer sentences, follow-up only when allowed", () => {
    const out = { structure: 9, specifics: 0, metrics: 3, relevance: 3, communication: 3, strengths: ["Clear", "Clear"],
      betterAnswer: "At Acme I ran Kafka and shipped machine learning features. I led 40 engineers at Netflix.", followUp: "What was the measurable result here?" };
    const ref = "Acme Engineer Ran Kafka Shipped machine learning features";
    const r = buildRubric(out, ref, true);
    expect(r.rubric).toMatchObject({ structure: 5, specifics: 0, total: 56, strengths: ["Clear"] });
    expect(r.rubric.betterAnswer).toContain("Kafka");
    expect(r.rubric.betterAnswer).not.toMatch(/Netflix|40/);
    expect(r.followUp).toBe(out.followUp);
    expect(buildRubric(out, ref, false).followUp).toBeNull();
    expect(totalOf({ structure: 0, specifics: 0, metrics: 0, relevance: 0, communication: 0 })).toBe(0);
    expect(buildRubric({ structure: -2, specifics: 2.6, metrics: NaN, relevance: 3, communication: 7 }, "", false).rubric).toMatchObject({ structure: 0, specifics: 3, metrics: 0, communication: 5 });
    expect(totalOf({ structure: 5, specifics: 5, metrics: 5, relevance: 5, communication: 5 })).toBe(100);
  });
  it("aggregate averages dimensions and totals and ranks improve points by frequency", () => {
    const o = aggregate([rubric(2, { improve: ["Add metrics", "Be concise"] }), rubric(4, { improve: ["Add metrics"] }), rubric(5, { improve: ["Own it"] })])!;
    expect(o.structure).toBe(3.7);
    expect(o.total).toBe(Math.round((40 + 80 + 100) / 3));
    expect(o.improve[0]).toBe("Add metrics");
    expect(aggregate([])).toBeNull();
  });
});

describe("company brief guard", () => {
  const sources = [
    { n: 1, title: "Acme Corp", url: "https://en.wikipedia.org/wiki/Acme", text: "Acme Corp makes rocket skates. It was founded in 1949 in Arizona." },
    { n: 2, title: "Acme launches Roadrunner API", url: "https://news.example/acme", text: "Acme launched the Roadrunner API for developers." },
  ];
  const ctx = { company: "Acme", role: "Engineer", jobText: "Python and Kafka", resume: RESUME, profile: "", sources, news: [] };
  it("keeps cited, grounded company claims; drops uncited and fabricated ones; cites only used sources", () => {
    const { brief, dropped } = buildBrief({
      summary: "Acme Corp makes rocket skates [1]. Acme was founded on Mars in 1802 [1]. It is loved by everyone.",
      products: ["Roadrunner API [2]", "Quantum Toaster [1]", "Uncited product"],
      interviewNotes: ["Rocket skates [7]"],
      tellMeAboutYourself: "I'm a backend engineer at Acme who ran Kafka. I worked at Netflix for 10 years.",
      whyUs: "Acme launched the Roadrunner API for developers [2]. I built data pipelines with Python.",
      questionsToAsk: ["How does the team use Kafka today?", "How does the Zorblax team ship?"],
    }, ctx);
    expect(brief.company.summary).toBe("Acme Corp makes rocket skates.");
    expect(brief.company.products).toEqual(["Roadrunner API"]);
    expect(brief.company.interviewNotes).toEqual([]);
    expect(brief.company.sources.map((s) => s.url)).toEqual(sources.map((s) => s.url));
    expect(brief.tellMeAboutYourself).not.toMatch(/Netflix|10/);
    expect(brief.tellMeAboutYourself).toContain("Kafka");
    expect(brief.whyUs).toContain("Roadrunner");
    expect(brief.questionsToAsk).toContain("How does the team use Kafka today?");
    expect(brief.questionsToAsk.join(" ")).not.toContain("Zorblax");
    expect(brief.questionsToAsk.length).toBeGreaterThanOrEqual(4);
    expect(dropped).toBeGreaterThanOrEqual(6);
  });
  it("a citation after the period stays with its sentence", () => {
    expect(buildBrief({ summary: "Acme Corp makes rocket skates. [1] It was founded in 1949 in Arizona. [1]" }, ctx).brief.company.summary)
      .toBe("Acme Corp makes rocket skates. It was founded in 1949 in Arizona.");
  });
  it("no sources: empty company section, never invented", () => {
    const { brief } = buildBrief({ summary: "Acme is huge [1].", products: ["Skates [1]"] }, { ...ctx, sources: [] });
    expect(brief.company).toMatchObject({ summary: expect.stringMatching(/^Primer found little recent public information about Acme/), products: [], sources: [] });
    expect(brief.whyUs).toContain(PLACEHOLDER); // a 2-word JD has nothing to quote
    expect(brief.whyUsBasis).toBe("none");
  });
});
