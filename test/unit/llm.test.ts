import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { llmObject } from "@/lib/llm";

const Plan = z.object({
  topics: z.array(z.object({ name: z.string(), phrases: z.array(z.string()).min(1).max(2) })).max(6),
});
const Enrich = z.object({
  items: z.array(z.object({
    index: z.number(), summary: z.string(), topic: z.string(), difficulty: z.enum(["beginner", "intermediate", "advanced"]),
    quality: z.number().min(0).max(1),
    quiz: z.object({ question: z.string(), choices: z.array(z.string()), answerIndex: z.number(), explanation: z.string() }).nullable(),
  })),
});

describe("llm mock", () => {
  beforeAll(() => { process.env.LLM_PROVIDER = "mock"; });
  it("returns a schema-valid plan", async () => {
    const { output, usage } = await llmObject(Plan, { task: "plan" }, "sys", "Goal: Learn retrieval augmented generation\nLevel: beginner");
    expect(output.topics.map((t) => t.name)).toEqual(["Learn", "retrieval", "augmented"]);
    expect(output.topics[0].phrases).toEqual(["Learn fundamentals"]);
    expect(usage).toEqual({ calls: 1, inputTokens: 10, outputTokens: 20 });
  });
  it("returns n schema-valid enrichments", async () => {
    const { output } = await llmObject(Enrich, { task: "enrich", n: 3 }, "sys", "#0 A\ntext\n#1 B\ntext\n#2 C\ntext");
    expect(output.items).toHaveLength(3);
    expect(output.items[2]).toMatchObject({ index: 2, summary: "C. text", difficulty: "beginner", quality: 0.8 });
    expect(output.items[0].quiz?.choices).toHaveLength(4);
    expect(output.items[0].quiz?.choices[0]).toBe("text"); // grounded in the item's text
  });
  it("returns 2 alternative phrases per reflect topic", async () => {
    const { output } = await llmObject(Plan, { task: "reflect" }, "sys", "Goal: g\nTopic: Vectors | failed: a; b\nTopic: Chunking | failed: c");
    expect(output.topics).toEqual([
      { name: "Vectors", phrases: ["Vectors alternative", "Vectors explained"] },
      { name: "Chunking", phrases: ["Chunking alternative", "Chunking explained"] },
    ]);
  });
  it("the task travels beside the prompt: a prompt carrying a [[MARKER]] is rejected", async () => {
    await expect(llmObject(Plan, { task: "plan" }, "sys", "[[PLAN]]\nGoal: g")).rejects.toThrow(/test marker/);
  });
});
