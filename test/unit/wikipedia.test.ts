import { readFileSync } from "node:fs";
import { describe, it, expect, vi, afterEach } from "vitest";
import { parseWikipedia, retryAfterMs, wikiFetch } from "@/lib/connectors/wikipedia";

describe("parseWikipedia", () => {
  const raw = JSON.parse(readFileSync("test/fixtures/wikipedia.json", "utf8"));
  it("returns articles in search-rank order with license + attribution, skipping empty extracts", () => {
    const items = parseWikipedia(raw);
    expect(items.map((i) => i.title)).toEqual(["Sourdough", "Pre-ferment"]);
    expect(items[0]).toMatchObject({
      type: "article", source: "wikipedia", url: "https://en.wikipedia.org/wiki/Sourdough",
      license: "CC BY-SA 4.0", attribution: "Wikipedia contributors",
    });
    expect(items[1].text).toBe("A pre-ferment (also known as bread starter) is a fermentation starter used in indirect methods of bread making. It may also be called mother dough.");
  });
  it("tolerates an empty response", () => {
    expect(parseWikipedia({})).toEqual([]);
  });
});

describe("wikiFetch (polite limiter)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("serializes requests with a gap and retries a 429 after Retry-After (at most 2 times)", async () => {
    const starts: number[] = [];
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      starts.push(Date.now());
      n++;
      return n === 1 ? new Response("", { status: 429, headers: { "retry-after": "0" } }) : new Response("ok");
    }));
    const [a, b] = await Promise.all([wikiFetch("https://w/1", {}, 40), wikiFetch("https://w/2", {}, 40)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(starts).toHaveLength(3); // 429 → retry → second request
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(38);
  });
  it("gives up after 2 retries and returns the 429", async () => {
    const f = vi.fn(async () => new Response("", { status: 429, headers: { "retry-after": "0" } }));
    vi.stubGlobal("fetch", f);
    expect((await wikiFetch("https://w/3", {}, 1)).status).toBe(429);
    expect(f).toHaveBeenCalledTimes(3);
  });
  it("Retry-After: seconds or HTTP date, capped at 10 s, 1 s default", () => {
    expect(retryAfterMs("3")).toBe(3000);
    expect(retryAfterMs("120")).toBe(10_000);
    expect(retryAfterMs(null)).toBe(1000);
    expect(retryAfterMs(new Date(5_000).toUTCString(), 0)).toBe(5000);
  });
});
