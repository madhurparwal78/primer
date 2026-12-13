import "./env-clean";
import { generateText, streamText, Output, type LanguageModel, type LanguageModelUsage, type ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOllama } from "ollama-ai-provider-v2";
import { AsyncLocalStorage } from "node:async_hooks";
import type { z } from "zod";
import { assertOwnerActive, currentAi, type Ai } from "./ai-settings";
import { cliObject, cliText, isCliProvider } from "./cli-llm";
import type { LlmUsage } from "./types";

/**
 * What an LLM call is for. Real providers never see it; the mock provider (tests) answers by it, so prompts carry no
 * test markers. Fields beyond `task` are what the mock needs to shape its answer.
 */
export type LlmTask =
  | { task: "plan" } | { task: "reflect" } | { task: "enrich"; n: number } | { task: "curated"; n: number } | { task: "lesson"; n: number }
  | { task: "scene" } | { task: "manim" } | { task: "deepdive" } | { task: "interview"; kind: "tech" | "story"; n: number }
  | { task: "questions"; n: number } | { task: "tailor" } | { task: "apply-prep" } | { task: "import" } | { task: "stories" }
  | { task: "mock-score"; followUp: boolean; dims: string[] } | { task: "brief" } | { task: "platform-import" }
  | { task: "profile-rewrite"; platform: string } | { task: "ping" };

function mockJson(t: LlmTask, prompt: string): unknown {
  if (t.task === "ping") return { ok: true };
  // curated: blocks "#i title\nsection" → about/learn echoing the title (grounded).
  if (t.task === "curated") {
    return {
      items: Array.from({ length: t.n }, (_, i) => {
        const block = prompt.match(new RegExp(`^#${i} (.*)\\n(.*)$`, "m"));
        return { index: i, about: `${block?.[1] ?? "Item"} (${block?.[2] || "curated"})`, learn: `Use ${block?.[1] ?? "it"}` };
      }),
    };
  }
  if (t.task === "enrich") {
    return {
      items: Array.from({ length: t.n }, (_, i) => {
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
  // lesson: blocks "#i topic\nsource" → a lesson echoing the source (grounded), plus a fabricated sentence and key point
  // (purple elephants) the server must drop.
  if (t.task === "lesson") {
    return {
      lessons: Array.from({ length: t.n }, (_, i) => {
        const block = prompt.match(new RegExp(`^#${i} (.*)\\n(.*)$`, "m"));
        const text = block?.[2] ?? "";
        const words = text.split(/\s+/).filter(Boolean);
        const answer = text.split(/[^\p{L}\p{N}]+/u).sort((a, b) => b.length - a.length)[0] || "A";
        return {
          index: i,
          what: `${text.split(/(?<=[.!?])\s/)[0]} Purple elephants quietly juggle neon violins.`,
          steps: [0, 1, 2].map((k) => `Step ${k + 1}: ${words.slice(k * 4, k * 4 + 4).join(" ")}`),
          example: text.slice(0, 120),
          keyPoints: [text.slice(0, 150), `${block?.[1] ?? "It"} matters: ${words.slice(0, 8).join(" ")}`, "Purple elephants juggle neon violins"],
          quiz: { question: `Which word best fits lesson ${i}?`, choices: [answer, "Option B", "Option C"], answerIndex: 0, explanation: `${answer} is correct.` },
        };
      }),
    };
  }
  // scene: "Topic: …", "- fact" lines → a valid scene whose boxes/captions echo the facts (grounded).
  if (t.task === "scene") {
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
  // manim (plain-text turn, PROMPT.md protocol): a python block; a retry turn ("failed with:") gets "fixed" code.
  if (t.task === "manim") {
    const topic = prompt.match(/^Topic: (.*)$/m)?.[1] ?? "Topic";
    const fixed = prompt.includes("failed with:") ? "  # fixed" : "";
    return `\`\`\`python\nfrom manim import *\n\n\nclass Explainer(Scene):\n    def construct(self):${fixed}\n        self.play(Write(Text(${JSON.stringify(topic)})))\n\`\`\`\n`;
  }
  // deepdive: sources "[n] title (source)\ntext" → sectioned markdown echoing them with citations, plus one
  // ungrounded paragraph and a URL (both must be removed server-side) and a messy mermaid (must be sanitized).
  if (t.task === "deepdive") {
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
      flow: srcs.slice(0, 3).map((x) => `Read ${x.title}`).concat(srcs.length < 3 ? [`Review ${topic}`, `Apply ${topic}`].slice(0, 3 - srcs.length) : []),
      slides: [
        ...srcs.slice(0, 4).map((x, i) => ({ title: `Part ${i + 1} 🚀`, points: [x.text.slice(0, 100)], visual: i === 0 ? "flow" : "none", focus: 0 })),
        { title: "Off topic", points: ["Purple elephants juggle neon violins"], visual: "none" }, // ungrounded: dropped
      ],
    };
  }
  // interview (kind tech|story, n): k questions cycling "Categories:" over "Topics:". Story outlines echo the first
  // resume line (grounded) plus one fabricated bullet the server must drop.
  if (t.task === "interview") {
    const cats = (prompt.match(/^Categories: (.*)$/m)?.[1] ?? "technical").split(", ");
    const topics = (prompt.match(/^Topics: (.*)$/m)?.[1] ?? "Basics").split("; ").filter(Boolean);
    const resumeLine = prompt.match(/^Resume:\n"""\n([\s\S]*?)\n"""/m)?.[1].split("\n").find((l) => l.trim().length > 20)?.trim();
    return {
      questions: Array.from({ length: t.n }, (_, i) => {
        const category = cats[i % cats.length];
        const topic = topics[i % topics.length] ?? "Basics";
        const story = category === "behavioral" || category === "resume";
        return {
          category, topic, question: `How would you approach ${topic} as a ${category} question number ${i}?`,
          lookingFor: [`Understanding of ${topic}`, "Clear structure"],
          answerOutline: story ? [...(resumeLine ? [`Situation: ${resumeLine}`] : []), "Increased revenue 300% at Google"] : [`Define ${topic}`, `Apply ${topic}`, "Trade-offs"],
          followUps: [`What else about ${topic}?`], difficulty: "intermediate", sources: [0, 99],
        };
      }),
    };
  }
  // questions (n): blocks "#i title\ntext" → one quiz per item whose answer is the item's longest word (grounded);
  // item 0 also gets a duplicate, and the last item an ungrounded answer (both must be dropped).
  if (t.task === "questions") {
    const n = t.n;
    return {
      items: Array.from({ length: n }, (_, i) => {
        const block = prompt.match(new RegExp(`^#${i} (.*)\\n(.*)$`, "m"));
        const answer = i === n - 1 && n > 1 ? "Zyxwvut" : (block ? `${block[2]} ${block[1]}` : "").split(/[^\p{L}\p{N}]+/u).sort((a, b) => b.length - a.length)[0] || "A";
        return { index: i, question: `Which word matters in item ${i}?`, choices: [answer, "Option B", "Option C"], answerIndex: 0, explanation: `${answer} is correct.` };
      }).concat(n ? [{ index: 0, question: "Duplicate?", choices: ["x", "y"], answerIndex: 0, explanation: "" }] : []),
    };
  }
  // tailor: B0 gets a fabricated rewrite (Kubernetes, 40%: must be dropped); B1 a grounded one with the metric
  // placeholder; others a grounded one with the first supported keyword. Summary: one line per "Skills:" entry (grounded).
  // Skills: one evidenced + one invented of each kind (the invented ones must be dropped).
  // apply-prep: a letter echoing the resume's first skill and headline, plus one fabricated sentence (Google, 300%:
  // must be dropped); 3 answers, one fabricated (the server fills up to 4 with placeholders).
  if (t.task === "apply-prep") {
    const resume = prompt.match(/Resume:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "";
    const [, headline = "", , , skills = ""] = resume.split("\n");
    const skill = skills.split(", ")[0] ?? "";
    return {
      coverLetter: `Dear Hiring Manager,\nI am a ${headline.toLowerCase()} who works with ${skill}. I increased revenue 300% at Google. I would bring that to the team [add detail].\nSincerely`,
      answers: [
        { question: "Why this role?", answer: `It uses ${skill}, which I work with.` },
        { question: "Years of experience with the main skill?", answer: "I have 12 years at Microsoft." },
        { question: "Notice period?", answer: "[add detail]" },
      ],
    };
  }
  if (t.task === "tailor") {
    const kws = (prompt.match(/^Job keywords the resume already supports, most important first: (.*)$/m)?.[1] ?? "").split(", ").filter((k) => k && k !== "(none)");
    const bullets = [...prompt.matchAll(/^B(\d+): (.+)$/gm)].map((m) => ({ id: Number(m[1]), text: m[2] }));
    const skills = (prompt.match(/^Skills: (.*)$/m)?.[1] ?? "").split(", ").filter(Boolean);
    const lc = (t: string) => `${t.charAt(0).toLowerCase()}${t.slice(1)}`;
    return {
      summaryLines: skills.slice(0, 3).map((s) => `Hands-on with ${s}`),
      bullets: bullets.map((b) => ({
        id: b.id,
        after: b.id === 0 ? `${b.text}, cutting latency 40% with Kubernetes`
          : b.id === 1 ? `Delivered ${lc(b.text)}${kws[0] ? ` with ${kws[0]}` : ""}, improving reliability by [add metric]`
          : `Delivered ${lc(b.text)}${kws[0] ? ` with ${kws[0]}` : ""}`,
        reason: "Surfaces a job keyword",
      })),
      skills: { functional: ["data pipelines", "on-call leadership"], technical: [...kws.slice(0, 2), "Kubernetes"] },
    };
  }
  // import: echoes the text (first line = name, "- " lines = bullets, "Skills" line) plus one fabricated bullet
  // and a fabricated company the server must drop.
  if (t.task === "import") {
    const text = prompt.match(/Resume text:\n"""\n([\s\S]*)\n"""/)?.[1] ?? "";
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const skills = lines.find((l) => /^skills:/i.test(l))?.replace(/^skills:\s*/i, "").split(/,\s*/) ?? [];
    return {
      name: lines[0] ?? null,
      email: text.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? null,
      experience: [
        { title: lines[1] ?? null, company: null, bullets: [...lines.filter((l) => l.startsWith("- ")).map((l) => l.slice(2)), "Grew revenue 300% at Google"] },
        { title: "Staff Engineer", company: "Initech", bullets: [] },
      ],
      skills,
    };
  }
  // reflect: one "Topic: <name> | failed: ..." line per thin topic → two new phrases each.
  if (t.task === "reflect") {
    const names = [...prompt.matchAll(/^Topic: (.+?) \|/gm)].map((m) => m[1]);
    return { topics: names.map((name) => ({ name, phrases: [`${name} alternative`, `${name} explained`] })) };
  }
  // stories: one story per resume line (>= 15 chars, max 5) echoing it, plus a fabricated result/metric (Google, 300%)
  // and an unknown competency that the server must drop.
  if (t.task === "stories") {
    const lines = (prompt.match(/Resume:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "").split("\n").map((l) => l.trim()).filter((l) => l.length >= 15).slice(0, 5);
    return {
      stories: lines.map((l) => ({
        title: l.slice(0, 40), situation: `I worked on this: ${l}.`, task: "[add detail]", action: `${l}.`,
        result: "I increased revenue 300% at Google.", metrics: ["300% revenue growth"], competencies: ["impact", "heroism"],
      })),
    };
  }
  // mock-score (followUp, dims): long answers (> 80 chars) score 4s, short ones 2s (the "metrics" dim one
  // less); relevance s+1, or 1 when a long answer shares no content word (5+ letters) with the question (off-topic). The
  // better answer echoes the first background line plus a fabricated sentence (Netflix, 40) the server must drop.
  if (t.task === "mock-score") {
    const answer = prompt.match(/Answer:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "";
    const question = prompt.match(/^Question: (.*)$/m)?.[1] ?? "";
    const bg = (prompt.match(/background \(resume and stories\):\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "").split("\n").find((l) => l.trim().length > 10)?.trim() ?? "";
    const s = answer.length > 80 ? 4 : 2;
    const common = new Set(["would", "could", "should", "about", "which", "there", "their", "these", "those", "where", "explain", "describe", "difference", "between", "using", "other"]);
    const content = (t: string) => new Set((t.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((w) => !common.has(w)));
    const qw = content(question);
    const offTopic = answer.length > 80 && ![...content(answer)].some((w) => qw.has(w));
    const dims = t.dims;
    return {
      // Off-topic answers still get a confident correctness 5 (the real bug: the server's relevance gate must cap it).
      ...Object.fromEntries(dims.map((k) => [k, k === "metrics" ? s - 1 : offTopic && k === "correctness" ? 5 : s])), relevance: offTopic ? 1 : s + 1,
      strengths: ["Clear structure"], improve: ["Add a measurable result", "Say what you did yourself"],
      betterAnswer: `In my work as described: ${bg}. I then focused on the outcome for the team. I led 40 engineers at Netflix.`,
      followUp: t.followUp ? "What was the measurable result of your work?" : null,
    };
  }
  // brief: sources "[n] title\ntext" → summary/products echoing them with citations, plus uncited and fabricated
  // claims (Mars, 1802, quantum toaster) the server must drop; a pitch echoing the resume's headline + one fabrication.
  if (t.task === "brief") {
    const company = prompt.match(/^Company: (.*)$/m)?.[1] ?? "Company";
    const srcs = [...prompt.matchAll(/^\[(\d+)\] (.+)\n(.+)$/gm)].map((m) => ({ n: m[1], title: m[2], text: m[3] }));
    const headline = (prompt.match(/Resume:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "").split("\n")[1] ?? "";
    return {
      summary: [...srcs.slice(0, 2).map((s) => `${s.text.split(/(?<=\.)\s/)[0]} [${s.n}]`), `${company} was founded on Mars in 1802 [1].`, "It is loved by everyone."].join(" "),
      products: [...srcs.slice(0, 1).map((s) => `${s.title} [${s.n}]`), "Quantum Toaster [1]", "Uncited product"],
      values: [], interviewNotes: srcs.length > 1 ? [`${srcs[1].title} [${srcs[1].n}]`] : [],
      tellMeAboutYourself: `I'm a ${headline.toLowerCase()} and I enjoy building things. I worked at Netflix for 10 years. That is why this role fits me.`,
      whyUs: srcs.length ? `${srcs[0].text.split(/(?<=\.)\s/)[0]} I want to help with that.` : "I want to help.",
      questionsToAsk: ["What does a great first quarter look like in this role?", "How does the Zorblax team ship?", "Too short?"],
    };
  }
  // platform-import: echoes the first two leftover lines as headline/location and the "- " lines as skills, plus a
  // fabricated role (Initech) and skill (Kubernetes) the server must drop.
  if (t.task === "platform-import") {
    const lines = (prompt.match(/Profile text:\n"""\n([\s\S]*)\n"""/)?.[1] ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    return {
      headline: lines[0] ?? null, location: lines[1] ?? null,
      experience: [{ title: "Staff Engineer", company: "Initech", dates: "2019 - 2020", description: "Led everything" }],
      skills: [...lines.filter((l) => l.startsWith("- ")).map((l) => l.slice(2)), "Kubernetes"],
    };
  }
  // profile-rewrite (platform): headlines = one grounded (echoes the target role + first resume skill), one over 400
  // characters and one fabricated (Kubernetes at Google); an about with one fabricated sentence (300% at Google); role E0
  // echoed plus a fabrication; skillsAdd = one fabricated + one evidenced. The server must drop every fabrication.
  if (t.task === "profile-rewrite") {
    const role = prompt.match(/^Target role: (.*)$/m)?.[1] ?? "Engineer";
    const resume = prompt.match(/Resume:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "";
    const [, headline = "", , , skills = ""] = resume.split("\n");
    const skill = skills.split(", ")[0] ?? "";
    const e0 = prompt.match(/^E0: .*?\): (.*)$/m)?.[1] ?? "";
    return {
      headlines: [`${role} | ${skill}`, `${role} | ${"very long ".repeat(45)}`, `${role} | Kubernetes expert at Google`],
      about: `I'm a ${headline.toLowerCase()} who works with ${skill}. I increased revenue 300% at Google. Let's connect.`,
      experience: e0 ? [{ index: 0, after: `${e0} Also led 40 engineers at Netflix.` }] : [],
      skillsAdd: ["Kubernetes", skill], skillsOrder: [skill],
      naukri: t.platform === "naukri" ? { resumeHeadline: `${role} with hands-on ${skill} work | Kubernetes at Google`, keySkills: [skill, "Kubernetes", "Communication"], profileSummary: `I work with ${skill}. I increased revenue 300% at Google.` } : null,
    };
  }
  // plan: goal title is the first line ("Goal: <title>" or bare title).
  const title = (prompt.split("\n").find((l) => l.trim()) ?? "goal").replace(/^goal:\s*/i, "").trim();
  const words = title.split(/\s+/).filter((w) => w.length > 2);
  const topics = (words.length ? words : ["Basics"]).slice(0, 3);
  while (topics.length < 3) topics.push(`${topics[0]} ${topics.length + 1}`);
  // Goals whose title says "hobby" plan as non-academic (no arXiv) so tests can exercise that path.
  return {
    topics: topics.map((name) => ({ name, phrases: [`${name} fundamentals`], objectives: [`Explain ${name}`, `Apply ${name} to an example`] })),
    academic: !/hobby/i.test(title),
  };
}

function mockModel(task: LlmTask) {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const text = prompt
        .filter((m) => m.role === "user")
        .flatMap((m) => m.content)
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      // Prompts are for the model only: test plumbing (the old "[[TASK]]" markers) must never reach a real provider.
      if (/\[\[[A-Z_]+/.test(text)) throw new Error(`prompt carries a test marker: ${text.match(/\[\[[A-Z_]+[^\n]*/)![0]}`);
      return {
        content: [{ type: "text", text: ((r) => (typeof r === "string" ? r : JSON.stringify(r)))(mockJson(task, text)) }],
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

/** An AI SDK model for the resolved engine (ai-settings: owner's app setting > .env). */
export function getModel(task: LlmTask, ai: Ai): LanguageModel {
  const id = ai.model;
  switch (ai.provider) {
    case "ollama": return createOllama({ baseURL: ai.baseUrl })(id);
    case "anthropic": return createAnthropic({ apiKey: ai.apiKey, baseURL: ai.baseUrl })(id);
    case "google": return createGoogleGenerativeAI({ apiKey: ai.apiKey })(id);
    case "openai-compatible": return createOpenAICompatible({ name: "byok", baseURL: ai.baseUrl ?? "", apiKey: ai.apiKey })(id);
    case "mock": return mockModel(task);
    case "claude-cli":
    case "codex-cli":
      throw new Error(`${ai.provider} runs through its CLI (llmObject/llmText), not an AI SDK model`);
  }
}

// Local Ollama serves one request at a time. The worker runs research, deep-dive and animate jobs concurrently, so
// requests queued inside Ollama and, being non-streaming, got no response headers until generation finished: Node's
// fetch aborted them after 300 s ("Headers Timeout Error"). For Ollama we therefore (1) run one LLM call at a time per
// process (FIFO) and (2) stream, so headers arrive with the first token. Hosted providers keep plain generateText.
// Two lanes: a waiting user's job (mock scoring, story drafts…, run inside llmLane.run("interactive")) takes the next
// free slot ahead of queued background calls (research, deep dives, animations); the call in flight is never preempted.
export type LlmLane = "interactive" | "background";
export const llmLane = new AsyncLocalStorage<LlmLane>();
const waiting: Record<LlmLane, (() => void)[]> = { interactive: [], background: [] };
let busy = false;
/** One call at a time per process, interactive lane first. Exported for tests; Ollama and subscription CLIs use it. */
export async function llmGate<T>(fn: () => Promise<T>): Promise<T> {
  if (busy) await new Promise<void>((resolve) => waiting[llmLane.getStore() ?? "background"].push(resolve));
  else busy = true;
  try {
    return await fn();
  } finally {
    const next = waiting.interactive.shift() ?? waiting.background.shift();
    if (next) next(); // the slot passes straight to the next caller
    else busy = false;
  }
}
// Subscription CLIs are also run one at a time (plan rate limits; one process per call).
const oneAtATime = <T>(ai: Ai, fn: () => Promise<T>): Promise<T> => (ai.provider === "ollama" || isCliProvider(ai.provider) ? llmGate(fn) : fn());
const toUsage = (u: LanguageModelUsage): LlmUsage => ({ calls: 1, inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 });

/** A budget-counted structured call (research runs, the interview-questions job). */
export type LlmCall = <T>(schema: z.ZodType<T>, task: LlmTask, prompt: string) => Promise<T>;

export async function llmObject<T>(schema: z.ZodType<T>, task: LlmTask, system: string, prompt: string): Promise<{ output: T; usage: LlmUsage }> {
  const ai = await currentAi();
  await assertOwnerActive(ai); // AI_WHEN_ACTIVE: no calls on the owner's engine while they are away
  return oneAtATime(ai, async () => {
    if (isCliProvider(ai.provider)) return cliObject(schema, system, prompt, ai);
    if (ai.provider === "ollama") {
      const r = streamText({ model: getModel(task, ai), system, prompt, output: Output.object({ schema }), maxRetries: 1, onError: () => {} });
      return { output: await r.output, usage: toUsage(await r.totalUsage) };
    }
    const r = await generateText({ model: getModel(task, ai), system, prompt, output: Output.object({ schema }), maxRetries: 1 });
    return { output: r.output, usage: toUsage(r.usage) };
  });
}

/** Plain-text multi-turn call (few-shot / retry conversations, e.g. Manim code). Worker only. */
export async function llmText(task: LlmTask, system: string, messages: ModelMessage[]): Promise<{ text: string; usage: LlmUsage }> {
  // qwen3 on Ollama "thinks" inline in plain-text mode even with think:false (~18k chars, ~4 min, stray code fences,
  // then a literal </think>). Its documented soft switch "/no_think" on the last user turn turns that off.
  const ai = await currentAi();
  await assertOwnerActive(ai); // AI_WHEN_ACTIVE: no calls on the owner's engine while they are away
  const noThink = ai.provider === "ollama" && /qwen3/i.test(ai.model);
  const last = messages.at(-1);
  const msgs = noThink && last?.role === "user" && typeof last.content === "string"
    ? [...messages.slice(0, -1), { ...last, content: `${last.content}\n/no_think` }]
    : messages;
  return oneAtATime(ai, async () => {
    if (isCliProvider(ai.provider)) return cliText(system, msgs, ai);
    const args = { model: getModel(task, ai), system, messages: msgs, maxRetries: 1, providerOptions: { ollama: { think: false } } };
    let text: string;
    let usage: LanguageModelUsage;
    if (ai.provider === "ollama") {
      const r = streamText({ ...args, onError: () => {} });
      [text, usage] = [await r.text, await r.totalUsage];
    } else {
      const r = await generateText(args);
      [text, usage] = [r.text, r.usage];
    }
    return { text: text.replace(/^[\s\S]*<\/think>/, "").trim(), usage: toUsage(usage) };
  });
}
