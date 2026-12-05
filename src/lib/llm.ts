import { generateText, Output, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOllama } from "ollama-ai-provider-v2";
import type { z } from "zod";
import { config } from "./config";
import type { LlmUsage } from "./types";

function mockJson(prompt: string): unknown {
  // [[CURATED n=k]]: blocks "#i title\nsection" → about/learn echoing the title (grounded).
  const curated = prompt.match(/\[\[CURATED n=(\d+)\]\]/);
  if (curated) {
    return {
      items: Array.from({ length: Number(curated[1]) }, (_, i) => {
        const block = prompt.match(new RegExp(`^#${i} (.*)\\n(.*)$`, "m"));
        return { index: i, about: `${block?.[1] ?? "Item"} (${block?.[2] || "curated"})`, learn: `Use ${block?.[1] ?? "it"}` };
      }),
    };
  }
  const enrich = prompt.match(/\[\[ENRICH n=(\d+)\]\]/);
  if (enrich) {
    return {
      items: Array.from({ length: Number(enrich[1]) }, (_, i) => {
        // Grounded answer: the longest word of item i's text (prompt block "#i title\ntext").
        const block = prompt.match(new RegExp(`^#${i} (.*)\\n(.*)$`, "m"));
        const answer = (block ? `${block[2]} ${block[1]}` : "").split(/[^\p{L}\p{N}]+/u).sort((a, b) => b.length - a.length)[0] || "A";
        return {
          index: i,
          summary: block ? `${block[1]}. ${block[2]}`.slice(0, 200) : `Item ${i}`, // grounded: echoes the item's own text
          topic: "Basics",
          difficulty: "beginner",
          quality: 0.8,
          about: block ? block[1] : `Item ${i}`,
          learn: block ? `Explain ${block[1]}` : `Explain item ${i}`,
          keyPoints: block ? [block[2].slice(0, 150), block[1]] : [],
          flow: block ? [`Read ${block[1]}`, `Note ${block[2].slice(0, 60)}`, `Review ${block[1]}`] : null,
          quiz: { question: `What is item ${i} about?`, choices: [answer, "Option B", "Option C", "Option D"], answerIndex: 0, explanation: `${answer} is correct.` },
        };
      }),
    };
  }
  // [[REFLECT]]: one "Topic: <name> | failed: ..." line per thin topic → two new phrases each.
  if (prompt.startsWith("[[REFLECT]]")) {
    const names = [...prompt.matchAll(/^Topic: (.+?) \|/gm)].map((m) => m[1]);
    return { topics: names.map((name) => ({ name, phrases: [`${name} alternative`, `${name} explained`] })) };
  }
  // [[PLAN]]: goal title is the first non-marker line ("Goal: <title>" or bare title).
  const title = (prompt.split("\n").find((l) => l.trim() && !l.startsWith("[[")) ?? "goal").replace(/^goal:\s*/i, "").trim();
  const words = title.split(/\s+/).filter((w) => w.length > 2);
  const topics = (words.length ? words : ["Basics"]).slice(0, 3);
  while (topics.length < 3) topics.push(`${topics[0]} ${topics.length + 1}`);
  // Goals whose title says "hobby" plan as non-academic (no arXiv) so tests can exercise that path.
  return { topics: topics.map((name) => ({ name, phrases: [`${name} fundamentals`] })), academic: !/hobby/i.test(title) };
}

function mockModel() {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const text = prompt
        .filter((m) => m.role === "user")
        .flatMap((m) => m.content)
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      return {
        content: [{ type: "text", text: JSON.stringify(mockJson(text)) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 20, text: 20, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

export function getModel(): LanguageModel {
  const id = config.LLM_MODEL;
  switch (config.LLM_PROVIDER) {
    case "ollama": return createOllama({ baseURL: config.OLLAMA_BASE_URL })(id);
    case "anthropic": return createAnthropic({ apiKey: config.ANTHROPIC_API_KEY, baseURL: config.ANTHROPIC_BASE_URL })(id);
    case "google": return createGoogleGenerativeAI({ apiKey: config.GOOGLE_GENERATIVE_AI_API_KEY })(id);
    case "openai-compatible":
      return createOpenAICompatible({ name: "byok", baseURL: config.OPENAI_COMPATIBLE_BASE_URL ?? "", apiKey: config.OPENAI_COMPATIBLE_API_KEY })(id);
    case "mock": return mockModel();
  }
}

export async function llmObject<T>(schema: z.ZodType<T>, system: string, prompt: string): Promise<{ output: T; usage: LlmUsage }> {
  const r = await generateText({ model: getModel(), system, prompt, output: Output.object({ schema }), maxRetries: 1 });
  return { output: r.output, usage: { calls: 1, inputTokens: r.usage.inputTokens ?? 0, outputTokens: r.usage.outputTokens ?? 0 } };
}
