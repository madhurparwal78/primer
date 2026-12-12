import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { strictSchema } from "@/lib/cli-llm";
import { llmObject, llmText } from "@/lib/llm";
import { PlanSchema } from "@/lib/research/pipeline";

// Fake official CLIs on PATH: they record argv + stdin, and answer like the real ones (verified shapes).
const bin = mkdtempSync(path.join(tmpdir(), "primer-fake-cli-"));
const script = (name: string, body: string) => {
  writeFileSync(path.join(bin, name), `#!/bin/sh\ncat > "${bin}/${name}.stdin.$$"\necho "$@" > "${bin}/${name}.args.$$"\n${body}\n`);
  chmodSync(path.join(bin, name), 0o755);
};
// Oldest first by write time: the files are named by PID, and "9999" sorts after "10000" as text.
const calls = (name: string) => readdirSync(bin).filter((f) => f.startsWith(`${name}.stdin.`))
  .sort((a, b) => statSync(path.join(bin, a)).mtimeMs - statSync(path.join(bin, b)).mtimeMs);
const saved = { PATH: process.env.PATH, LLM_PROVIDER: process.env.LLM_PROVIDER };
afterEach(() => Object.assign(process.env, saved));

describe("subscription CLI providers", () => {
  it("strictSchema: every property required, optional ones nullable, no $schema", () => {
    const s = strictSchema(z.toJSONSchema(PlanSchema)) as { required: string[]; properties: { academic: unknown; topics: { items: { required: string[]; additionalProperties: boolean } } } };
    expect(s.required).toEqual(["topics", "academic"]);
    expect(s.properties.academic).toEqual({ anyOf: [{ type: "boolean" }, { type: "null" }] });
    expect(s.properties.topics.items.required).toEqual(["name", "phrases", "objectives"]);
    expect(s.properties.topics.items.additionalProperties).toBe(false);
    expect(JSON.stringify(s)).not.toContain("$schema");
  });

  it("claude-cli: prompt on stdin, schema + flags on argv, structured_output validated; one retry with the validation error", async () => {
    script("claude", `if [ "$(ls "${bin}" | grep -c 'claude.stdin')" -eq 1 ]; then
  echo '{"is_error":false,"result":"","structured_output":{"topics":[{"phrases":["x"]}]},"usage":{"input_tokens":3,"output_tokens":4}}'
else
  echo '{"is_error":false,"result":"","structured_output":{"topics":[{"name":"Bread","phrases":["x"]}]},"usage":{"input_tokens":3,"output_tokens":4}}'
fi`);
    Object.assign(process.env, { PATH: `${bin}:${saved.PATH}`, LLM_PROVIDER: "claude-cli" });
    const r = await llmObject(PlanSchema, { task: "plan" }, "SYS", "Plan sourdough; it's 'quoted' & $(not-a-shell)");
    expect(r.output).toEqual({ topics: [{ name: "Bread", phrases: ["x"] }] });
    expect(r.usage).toEqual({ calls: 2, inputTokens: 6, outputTokens: 8 });
    const stdins = calls("claude").map((f) => readFileSync(path.join(bin, f), "utf8")).sort((a, b) => a.length - b.length);
    expect(stdins[0]).toBe("Plan sourdough; it's 'quoted' & $(not-a-shell)"); // passed verbatim: no shell
    expect(stdins[1]).toMatch(/previous answer was not valid JSON for the schema: topics\.0\.name/);
    const args = readFileSync(path.join(bin, readdirSync(bin).find((f) => f.startsWith("claude.args."))!), "utf8");
    expect(args).toMatch(/^-p --output-format json --no-session-persistence --system-prompt SYS --tools {2}--json-schema \{/);
    expect(args).not.toContain("$schema");
  });

  it("codex-cli: strict --output-schema file, answer read from -o, nulls mapped back to absent", async () => {
    script("codex", `while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; fi; if [ "$1" = "--output-schema" ]; then cp "$2" "${bin}/codex.schema.json"; fi; shift; done
echo '{"topics":[{"name":"Bread","phrases":null,"objectives":null}],"academic":null}' > "$out"`);
    Object.assign(process.env, { PATH: `${bin}:${saved.PATH}`, LLM_PROVIDER: "codex-cli" });
    const r = await llmObject(PlanSchema, { task: "plan" }, "SYS", "Plan sourdough");
    expect(r.output).toEqual({ topics: [{ name: "Bread" }] });
    expect(JSON.parse(readFileSync(path.join(bin, "codex.schema.json"), "utf8")).required).toEqual(["topics", "academic"]);
    expect(readFileSync(path.join(bin, calls("codex")[0]), "utf8")).toBe("SYS\n\nPlan sourdough"); // no system flag: prepended
  });

  it("text calls flatten the conversation; a failing CLI surfaces as an error", async () => {
    script("claude", `echo '{"is_error":false,"result":"print(1)"}'`);
    Object.assign(process.env, { PATH: `${bin}:${saved.PATH}`, LLM_PROVIDER: "claude-cli" });
    const r = await llmText({ task: "manim" }, "SYS", [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }]);
    expect(r.text).toBe("print(1)");
    const stdin = readFileSync(path.join(bin, calls("claude").at(-1)!), "utf8");
    expect(stdin).toBe("User:\na\n\nAssistant:\nb\n\nUser:\nc");
    script("claude", `echo "not logged in" >&2; exit 1`);
    await expect(llmText({ task: "manim" }, "SYS", [{ role: "user", content: "a" }])).rejects.toThrow(/claude failed.*not logged in/s);
  });
});
