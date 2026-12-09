import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { BACKGROUND_QUEUES, INTERACTIVE_QUEUES, QUEUES } from "@/lib/research/enqueue";
import { llmGate, llmLane } from "@/lib/llm";
import { USER_JOBS } from "@/lib/user-jobs";

const SRC = path.resolve(__dirname, "../../src");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
// boss.send/insert/schedule/work("q"), defineJob({queue: "q"}), worker's interactive("q")
const USE = /\.(?:send|insert|schedule|work|createQueue)(?:<[^>]*>)?\(\s*"([\w-]+)"|\bqueue:\s*"([\w-]+)"|\binteractive(?:<[^>]*>)?\(\s*"([\w-]+)"/g;

describe("pg-boss queues", () => {
  const used = new Map<string, string>();
  for (const f of files(SRC)) for (const m of readFileSync(f, "utf8").matchAll(USE)) used.set(m[1] ?? m[2] ?? m[3], path.relative(SRC, f));

  it("every queue name used in src is created at startup by getBoss()", () => {
    expect(used.size).toBeGreaterThan(10);
    for (const [name, file] of used) expect(QUEUES, `"${name}" (used in ${file}) is missing from QUEUES`).toContain(name);
    expect(used.get("question-gen")).toBeDefined();
  });

  it("the worker registers a handler for every queue", () => {
    const worker = readFileSync(path.join(SRC, "worker.ts"), "utf8");
    const handled = new Set([...worker.matchAll(/\b(?:work|interactive)(?:<[^>]*>)?\(\s*"([\w-]+)"/g)].map((m) => m[1]).concat(USER_JOBS.map((j) => j.queue)));
    for (const name of QUEUES) expect(handled, `no worker for "${name}"`).toContain(name);
    expect(INTERACTIVE_QUEUES.filter((x) => (BACKGROUND_QUEUES as readonly string[]).includes(x))).toEqual([]);
  });
});

describe("LLM lanes (one call at a time, interactive first)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("an interactive call runs right after the in-flight call, ahead of queued background calls", async () => {
    const log: string[] = [];
    const call = (name: string, ms: number) => llmGate(async () => {
      log.push(`start ${name}`);
      await sleep(ms);
      log.push(`end ${name}`);
    });
    const t0 = Date.now();
    const bg = [call("research-1", 300), call("research-2", 300), call("deepdive", 300)];
    await sleep(20);
    let waited = 0;
    const mock = llmLane.run("interactive", async () => {
      const s = Date.now();
      await call("mock-score", 10);
      waited = Date.now() - s;
    });
    await Promise.all([...bg, mock]);
    expect(log.slice(0, 4)).toEqual(["start research-1", "end research-1", "start mock-score", "end mock-score"]);
    expect(waited).toBeLessThan(450); // ≤ one in-flight background call, not all three (≥ 900 ms)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
  });

  it("a failing call frees the slot", async () => {
    await expect(llmGate(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await llmGate(async () => 7)).toBe(7);
  });
});
