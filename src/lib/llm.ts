import { generateText, Output, type LanguageModel, type ModelMessage } from "ai";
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
          role: (["concept", "visual", "example", "deep"] as const)[i % 4],
          quiz: { question: `What is item ${i} about?`, choices: [answer, "Option B", "Option C", "Option D"], answerIndex: 0, explanation: `${answer} is correct.` },
        };
      }),
    };
  }
  // [[SCENE]]: "Topic: …", "- fact" lines → a valid scene whose boxes/captions echo the facts (grounded).
  if (prompt.startsWith("[[SCENE]]")) {
    const topic = prompt.match(/^Topic: (.*)$/m)?.[1] ?? "Topic";
    const facts = [...prompt.matchAll(/^- (.+)$/gm)].map((m) => m[1]).slice(0, 3);
    const boxes = facts.map((f, i) => ({ id: `b${i}`, type: "box" as const, label: f.slice(0, 60), x: 10 + i * 30, y: 50 }));
    const arrows = boxes.slice(1).map((b, i) => ({ id: `a${i}`, type: "arrow" as const, from: `b${i}`, to: b.id }));
    return {
      title: `How ${topic} works`,
      elements: [{ id: "t", type: "text", text: topic, x: 50, y: 10, size: "lg" }, ...boxes, ...arrows],
      steps: facts.map((f, i) => ({ caption: f.slice(0, 140), show: i === 0 ? ["t", "b0"] : [`b${i}`, `a${i - 1}`], highlight: [`b${i}`] })),
    };
  }
  // [[MANIM]] (plain-text turn, PROMPT.md protocol): a python block; a retry turn ("failed with:") gets "fixed" code.
  if (prompt.includes("[[MANIM]]")) {
    const topic = prompt.match(/^Topic: (.*)$/m)?.[1] ?? "Topic";
    const fixed = prompt.includes("failed with:") ? "  # fixed" : "";
    return `\`\`\`python\nfrom manim import *\n\n\nclass Explainer(Scene):\n    def construct(self):${fixed}\n        self.play(Write(Text(${JSON.stringify(topic)})))\n\`\`\`\n`;
  }
  // [[DEEPDIVE]]: sources "[n] title (source)\ntext" → sectioned markdown echoing them with citations, plus one
  // ungrounded paragraph and a URL (both must be removed server-side) and a messy mermaid (must be sanitized).
  if (prompt.startsWith("[[DEEPDIVE]]")) {
    const topic = prompt.match(/^Topic: (.*)$/m)?.[1] ?? "Topic";
    const srcs = [...prompt.matchAll(/^\[(\d+)\] (.+)\n(.+)$/gm)].map((m) => ({ n: m[1], title: m[2], text: m[3] }));
    const para = (k: number) => { const s = srcs[k % srcs.length]; return `${s.title}: ${s.text.slice(0, 300)} [${s.n}]`; };
    return {
      title: `${topic}, explained`,
      subtitle: `A closer look at ${topic}`,
      markdown: [
        "## Why it matters", para(0), "## The core idea", para(1), "Purple elephants quietly juggle neon violins tonight.",
        "## How it works", `${para(0)} See [the docs](https://example.com/docs) or https://example.com/raw for more. [9]`,
        "## Worked example", para(1), "## Common misconceptions", para(0), "## Key takeaways", para(1),
      ].join("\n\n"),
      mermaid: 'flowchart LR\n  A["Start (here)"] --> B[Read `docs`]\n  B -->|then| C{Done}',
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
  return {
    topics: topics.map((name) => ({ name, phrases: [`${name} fundamentals`], objectives: [`Explain ${name}`, `Apply ${name} to an example`] })),
    academic: !/hobby/i.test(title),
  };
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
        content: [{ type: "text", text: ((r) => (typeof r === "string" ? r : JSON.stringify(r)))(mockJson(text)) }],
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

/** Plain-text multi-turn call (few-shot / retry conversations, e.g. Manim code). Worker only. */
export async function llmText(system: string, messages: ModelMessage[]): Promise<{ text: string; usage: LlmUsage }> {
  // qwen3 on Ollama "thinks" inline in plain-text mode even with think:false (~18k chars, ~4 min, stray code fences,
  // then a literal </think>). Its documented soft switch "/no_think" on the last user turn turns that off.
  const noThink = config.LLM_PROVIDER === "ollama" && /qwen3/i.test(config.LLM_MODEL);
  const last = messages.at(-1);
  const msgs = noThink && last?.role === "user" && typeof last.content === "string"
    ? [...messages.slice(0, -1), { ...last, content: `${last.content}\n/no_think` }]
    : messages;
  const r = await generateText({ model: getModel(), system, messages: msgs, maxRetries: 1, providerOptions: { ollama: { think: false } } });
  return { text: r.text.replace(/^[\s\S]*<\/think>/, "").trim(), usage: { calls: 1, inputTokens: r.usage.inputTokens ?? 0, outputTokens: r.usage.outputTokens ?? 0 } };
}
