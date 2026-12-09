import { describe, expect, it } from "vitest";
import { llmObject } from "@/lib/llm";
import { buildRubric, ROUND_DIMS, OFF_TOPIC_DIM_MAX, OFF_TOPIC_MAX, scorePrompt, scoreSchema } from "@/lib/mock";

const question = "Explain the difference between an INNER JOIN and a LEFT JOIN in SQL, and when would you add an index to speed up a join?";
const score = async (answer: string) => {
  const { output } = await llmObject(scoreSchema("technical"), { task: "mock-score", followUp: false, dims: ROUND_DIMS.technical.map((d) => d.key) }, "score", scorePrompt({ roundType: "technical", question, answer, background: "", allowFollowUp: false }));
  return { raw: output, ...buildRubric(output, "", false, "technical") };
};

describe("mock technical relevance gate (QA: SQL JOIN question answered with fraud metrics)", () => {
  it("caps every dimension at 2 and the total at 40 even when the model says correctness 5", async () => {
    const { raw, rubric } = await score(
      "For fraud detection I would track precision and recall of the fraud model, chargeback rate, false positive rate on " +
      "flagged transactions, and monitor drift weekly with a dashboard for the risk team.");
    expect(raw.correctness).toBe(5); // the model's (mock) verdict: the bug the gate fixes
    expect(raw.relevance).toBeLessThanOrEqual(2);
    expect(rubric.offTopic).toBe(true);
    for (const k of ["structure", "specifics", "metrics", "relevance", "communication"] as const) expect(rubric[k]).toBeLessThanOrEqual(OFF_TOPIC_DIM_MAX);
    expect(rubric.total).toBeLessThanOrEqual(OFF_TOPIC_MAX);
  });
  it("a relevant answer is not capped", async () => {
    const { rubric } = await score(
      "An INNER JOIN returns only rows that match in both tables; a LEFT JOIN keeps every row of the left table and fills NULLs. " +
      "Add an index on the join key when the joined table is large and the join is selective.");
    expect(rubric.offTopic).toBeUndefined();
    expect(rubric.structure).toBeGreaterThan(OFF_TOPIC_DIM_MAX);
  });
  it("the prompt judges correctness relative to the asked question", () => {
    expect(scorePrompt({ roundType: "technical", question, answer: "x", background: "", allowFollowUp: false })).toMatch(/relative to THIS question/);
  });
});
