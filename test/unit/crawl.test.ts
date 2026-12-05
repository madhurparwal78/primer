import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPageText, isPublicWebUrl } from "@/lib/connectors/crawl";

afterEach(() => { vi.unstubAllGlobals(); process.env.CRAWL4AI_URL = ""; });

const crawlResponse = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body)));

describe("isPublicWebUrl", () => {
  it("accepts public web pages and refuses internal targets", () => {
    expect(isPublicWebUrl("https://example.com/post")).toBe(true);
    for (const u of ["http://169.254.169.254/latest", "http://db:5432", "http://localhost:3000", "http://[::1]/", "file:///etc/passwd",
      "https://printer.local/", "https://example.com:8443/", "javascript:alert(1)"]) expect(isPublicWebUrl(u), u).toBe(false);
  });
});

describe("fetchPageText", () => {
  it("is a no-op when crawl4ai is not configured or the URL is not public", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    expect(await fetchPageText("https://x.dev/a")).toBeNull();
    process.env.CRAWL4AI_URL = "http://c4a";
    expect(await fetchPageText("http://169.254.169.254/latest/meta-data")).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it("asks crawl4ai to honour robots.txt and returns cleaned text", async () => {
    process.env.CRAWL4AI_URL = "http://c4a";
    const raw = "# Title\n\n![img](x.png) Diffusion models [learn](https://l) to denoise. " + "word ".repeat(60);
    const f = crawlResponse({ results: [{ success: true, markdown: { fit_markdown: "", raw_markdown: raw } }] });
    vi.stubGlobal("fetch", f);
    expect(await fetchPageText("https://x.dev/a")).toMatch(/^Title Diffusion models learn to denoise\./);
    const body = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.crawler_config.params.check_robots_txt).toBe(true);
  });
  it("returns null when robots.txt refuses or the sidecar fails", async () => {
    process.env.CRAWL4AI_URL = "http://c4a";
    vi.stubGlobal("fetch", crawlResponse({ results: [{ success: false, status_code: 403, error_message: "Access denied by robots.txt" }] }));
    expect(await fetchPageText("https://x.dev/a")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await fetchPageText("https://x.dev/a")).toBeNull();
  });
});
