import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ModelMessage } from "ai";
import { config } from "@/lib/config";
import type { Ai } from "@/lib/ai-settings";
import type { LlmUsage } from "@/lib/types";

/**
 * Subscription CLIs as LLM providers: the user's own installed, logged-in official client is run non-interactively
 * (execFile, no shell, prompt on stdin, timeout, bounded output). We never read credential files or keychains; the CLI
 * handles its own login. Works only where the CLI lives: run the worker on the host (`npm run worker`), not in Docker.
 *
 * Verified flags (2026-12, claude 2.1.x, codex-cli 0.164):
 *   claude -p --output-format json --json-schema <schema> --no-session-persistence --system-prompt <s> --tools "" [--model m]
 *          → stdout JSON {is_error, result, structured_output, usage:{input_tokens, output_tokens}}
 *          (not --bare: it skips keychain reads, i.e. the subscription login)
 *   codex exec - --skip-git-repo-check --ephemeral -s read-only --color never --output-schema <file> -o <file> [-m m]
 *          → final message in the -o file; schema must be strict (every property required, optional ones nullable)
 * gemini-cli: not installed here, so not implemented (documented as untested in the README).
 */
export const CLI_PROVIDERS = { "claude-cli": "claude", "codex-cli": "codex" } as const;
export type CliProvider = keyof typeof CLI_PROVIDERS;
export const isCliProvider = (p: string): p is CliProvider => p in CLI_PROVIDERS;

function run(cmd: string, args: string[], input: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, timeout: config.CLI_TIMEOUT_SEC * 1000, maxBuffer: 32 * 1024 * 1024, env: process.env },
      (err, stdout, stderr) => (err ? reject(new Error(`${cmd} failed: ${err.message}\n${String(stderr).slice(-800)}`)) : resolve(String(stdout))));
    child.stdin?.end(input);
  });
}

/** OpenAI-style strict schema for codex: every property required, originally-optional ones made nullable. */
export function strictSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(strictSchema);
  if (!s || typeof s !== "object") return s;
  const o = Object.fromEntries(Object.entries(s).filter(([k]) => k !== "$schema").map(([k, v]) => [k, strictSchema(v)])) as Record<string, unknown>;
  if (o.type === "object" && o.properties && typeof o.properties === "object") {
    const required = new Set((o.required as string[] | undefined) ?? []);
    const props = o.properties as Record<string, unknown>;
    for (const k of Object.keys(props)) if (!required.has(k)) props[k] = { anyOf: [props[k], { type: "null" }] };
    o.required = Object.keys(props);
    o.additionalProperties = false;
  }
  return o;
}

/** null → absent, so codex's "nullable instead of optional" output validates against our .optional() fields. */
const dropNulls = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(dropNulls) : v && typeof v === "object"
    ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)])) : v;

const flatten = (messages: ModelMessage[]) =>
  messages.map((m) => `${m.role === "assistant" ? "Assistant" : "User"}:\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n\n");

async function call(ai: Ai, system: string, prompt: string, jsonSchema?: unknown): Promise<{ text: string; json?: unknown; usage: LlmUsage }> {
  const provider = ai.provider as CliProvider;
  const dir = await mkdtemp(path.join(tmpdir(), "primer-cli-"));
  try {
    if (provider === "claude-cli") {
      const args = ["-p", "--output-format", "json", "--no-session-persistence", "--system-prompt", system, "--tools", ""];
      if (jsonSchema) args.push("--json-schema", JSON.stringify(jsonSchema));
      if (ai.model) args.push("--model", ai.model);
      const out = JSON.parse(await run("claude", args, prompt, dir)) as {
        is_error?: boolean; result?: string; structured_output?: unknown; usage?: { input_tokens?: number; output_tokens?: number };
      };
      if (out.is_error) throw new Error(`claude: ${out.result ?? "error"}`);
      return { text: out.result ?? "", json: out.structured_output, usage: { calls: 1, inputTokens: out.usage?.input_tokens ?? 0, outputTokens: out.usage?.output_tokens ?? 0 } };
    }
    const outFile = path.join(dir, "out.txt");
    const args = ["exec", "-", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--color", "never", "-o", outFile];
    if (jsonSchema) {
      await writeFile(path.join(dir, "schema.json"), JSON.stringify(strictSchema(jsonSchema)));
      args.push("--output-schema", path.join(dir, "schema.json"));
    }
    if (ai.model) args.push("-m", ai.model);
    await run("codex", args, `${system}\n\n${prompt}`, dir);
    return { text: (await readFile(outFile, "utf8")).trim(), usage: { calls: 1, inputTokens: 0, outputTokens: 0 } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Structured output via a CLI, validated with the same zod schema; one retry with the validation error. */
export async function cliObject<T>(schema: z.ZodType<T>, system: string, prompt: string, ai: Ai): Promise<{ output: T; usage: LlmUsage }> {
  // claude's validator rejects zod's "$schema": draft/2020-12 key; neither CLI needs it.
  const { $schema: _drop, ...jsonSchema } = z.toJSONSchema(schema) as Record<string, unknown>;
  let p = prompt;
  const usage: LlmUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  for (let attempt = 0; ; attempt++) {
    const r = await call(ai, system, p, jsonSchema);
    usage.calls++;
    usage.inputTokens += r.usage.inputTokens;
    usage.outputTokens += r.usage.outputTokens;
    let raw: unknown;
    try {
      raw = r.json ?? JSON.parse(r.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch {
      raw = undefined;
    }
    const parsed = schema.safeParse(raw);
    const retry = parsed.success ? parsed : schema.safeParse(dropNulls(raw));
    if (retry.success) return { output: retry.data, usage };
    if (attempt >= 1) throw new Error(`${ai.provider}: output failed validation: ${retry.error.message.slice(0, 500)}`);
    p = `${prompt}\n\nYour previous answer was not valid JSON for the schema: ${retry.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}. Return corrected JSON only.`;
  }
}

/** Plain-text multi-turn call via a CLI (conversation flattened into one prompt). */
export async function cliText(system: string, messages: ModelMessage[], ai: Ai): Promise<{ text: string; usage: LlmUsage }> {
  const r = await call(ai, system, flatten(messages));
  return { text: r.text, usage: r.usage };
}
