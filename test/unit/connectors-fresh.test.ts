import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchHn } from "@/lib/connectors/hn";
import { fetchYoutubeExplainers, EXPLAINER_CHANNELS } from "@/lib/connectors/youtube";

const urls: string[] = [];
function stubFetch(body: (url: string) => unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body(url)), { status: 200 });
  }));
}
afterEach(() => {
  vi.unstubAllGlobals();
  urls.length = 0;
  delete process.env.YOUTUBE_API_KEY;
});

describe("fresh HN", () => {
  it("adds a created_at_i > now-30d filter only when fresh", async () => {
    stubFetch(() => ({ hits: [] }));
    await fetchHn("sourdough", 6, { fresh: true });
    await fetchHn("sourdough", 6);
    const f0 = new URL(urls[0]).searchParams.get("numericFilters")!;
    const since = Number(f0.match(/created_at_i>(\d+)/)![1]);
    expect(Math.abs(since - (Date.now() / 1000 - 30 * 86_400))).toBeLessThan(60);
    expect(new URL(urls[1]).searchParams.get("numericFilters")).toBe("points>20");
  });
});

describe("YouTube explainers", () => {
  const item = (id: string, title: string) => ({ id: { videoId: id }, snippet: { title, description: "", channelTitle: "c", publishedAt: "2024-01-01T00:00:00Z" } });
  it("is a no-op without YOUTUBE_API_KEY", async () => {
    stubFetch(() => ({ items: [] }));
    expect(await fetchYoutubeExplainers("fourier", () => true)).toEqual([]);
    expect(urls).toHaveLength(0);
  });
  it("tries channels in order (3Blue1Brown first), stops at the first relevant hit, tags youtube:explainer", async () => {
    process.env.YOUTUBE_API_KEY = "k";
    stubFetch((url) => {
      const ch = new URL(url).searchParams.get("channelId");
      return { items: ch === EXPLAINER_CHANNELS[0].id ? [item("a", "Unrelated")] : [item("b", "But what is a Fourier series?")] };
    });
    const hits = await fetchYoutubeExplainers("fourier series", (it) => /fourier/i.test(it.title));
    expect(urls.map((u) => new URL(u).searchParams.get("channelId"))).toEqual([EXPLAINER_CHANNELS[0].id, EXPLAINER_CHANNELS[1].id]);
    expect(hits).toEqual([expect.objectContaining({ externalId: "b", source: "youtube:explainer" })]);
    expect(EXPLAINER_CHANNELS[0].name).toBe("3Blue1Brown");
  });
});
