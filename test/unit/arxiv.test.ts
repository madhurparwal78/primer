import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setArxivGapMs, fetchArxiv, parseArxiv, parseArxivRss } from "@/lib/connectors/arxiv";

const fixture = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url), "utf8");

describe("arxiv", () => {
  afterEach(() => { vi.unstubAllGlobals(); __setArxivGapMs(3000); });

  it("parses Atom entries", () => {
    const items = parseArxiv(fixture("arxiv.xml"));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      type: "paper", externalId: "2401.01234", url: "https://arxiv.org/abs/2401.01234", source: "arxiv",
      title: "Retrieval-Augmented Generation for Large Language Models: A Survey",
      license: "arXiv metadata CC0", attribution: "Yunfan Gao, Yun Xiong, Xinyu Gao et al.", publishedAt: "2024-01-03T18:30:00Z",
    });
    expect(items[0].text).toMatch(/^Large language models show impressive capabilities but hallucinate\. Retrieval/);
    expect(items[0].text).not.toMatch(/\s{2}/);
    expect(items[1]).toMatchObject({ externalId: "2312.10997", attribution: "Ada Lovelace" });
  });

  it("handles a single entry and empty feed", () => {
    const one = fixture("arxiv.xml").replace(/<entry>[\s\S]*?<\/entry>/, "");
    expect(parseArxiv(one)).toHaveLength(1);
    expect(parseArxiv("<feed></feed>")).toEqual([]);
  });

  it("parses RSS items", () => {
    const items = parseArxivRss(fixture("arxiv-rss.xml"));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ externalId: "2405.00001", text: "We study scaling laws for sparse MoE models.", attribution: "Alice Smith, Bob Jones" });
    expect(items[1].attribution).toBe("Carol White, Dan Brown, Eve Black et al.");
    expect(items[0].publishedAt).toBe("2024-05-01T04:00:00.000Z");
  });

  it("spaces request starts by the gap", async () => {
    __setArxivGapMs(50);
    const starts: number[] = [];
    vi.stubGlobal("fetch", async () => { starts.push(Date.now()); return new Response("<feed></feed>"); });
    // Fake clock: real Date.now() can tick between the limiter's timestamp and fetch(), making a 50ms gap read as 49.
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(60); // clear any previous lastStart
      const t0 = Date.now();
      const all = Promise.all([fetchArxiv("a"), fetchArxiv("b"), fetchArxiv("c")]);
      await vi.runAllTimersAsync();
      await all;
      expect(starts[2] - t0).toBeGreaterThanOrEqual(100);
    } finally {
      vi.useRealTimers();
    }
    expect(starts).toHaveLength(3);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(50);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(50);
  });

  it("keeps the chain alive after a failure", async () => {
    __setArxivGapMs(0);
    let n = 0;
    vi.stubGlobal("fetch", async () => (++n === 1 ? new Response("", { status: 503 }) : new Response("<feed></feed>")));
    await expect(fetchArxiv("x")).rejects.toThrow("503");
    await expect(fetchArxiv("y")).resolves.toEqual([]);
  });
});

import { arxivQuery } from "@/lib/connectors/arxiv";
describe("arxivQuery", () => {
  it("ANDs meaningful terms and drops stopwords/short words", () => {
    expect(arxivQuery("monitoring and observability")).toBe("all:monitoring AND all:observability");
    expect(arxivQuery("a b")).toBe("all:a b");
  });
});
