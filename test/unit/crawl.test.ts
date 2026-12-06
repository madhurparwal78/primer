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
    const fit = "# Title\n\n![img](x.png) Diffusion models [learn](https://l) to denoise. " + "word ".repeat(60);
    const raw = "Sign In | Create Account | Forgot Password?\nHome About Courses Pricing Contact\n" + fit;
    const f = crawlResponse({ results: [{ success: true, markdown: { fit_markdown: fit, raw_markdown: raw } }] });
    vi.stubGlobal("fetch", f);
    // fit_markdown preferred; the 1-word heading is dropped as a fragment; links/images flattened
    expect(await fetchPageText("https://x.dev/a")).toMatch(/^Diffusion models learn to denoise\./);
    const body = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.crawler_config.params.check_robots_txt).toBe(true);
    expect(body.crawler_config.params.markdown_generator).toEqual({
      type: "DefaultMarkdownGenerator",
      params: { content_filter: { type: "PruningContentFilter", params: { threshold: 0.48, threshold_type: "dynamic", min_word_threshold: 10 } } },
    });
  });
  it("falls back to raw_markdown but still strips site chrome", async () => {
    process.env.CRAWL4AI_URL = "http://c4a";
    const raw = "Sign In | Create Account | Forgot Password?\nHome About Courses Pricing Contact\nGradient descent minimizes a loss step by step. " + "word ".repeat(60);
    vi.stubGlobal("fetch", crawlResponse({ results: [{ success: true, markdown: { fit_markdown: "", raw_markdown: raw } }] }));
    expect(await fetchPageText("https://x.dev/a")).toMatch(/^Gradient descent minimizes a loss step by step\./);
  });
  it("returns null when robots.txt refuses or the sidecar fails", async () => {
    process.env.CRAWL4AI_URL = "http://c4a";
    vi.stubGlobal("fetch", crawlResponse({ results: [{ success: false, status_code: 403, error_message: "Access denied by robots.txt" }] }));
    expect(await fetchPageText("https://x.dev/a")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await fetchPageText("https://x.dev/a")).toBeNull();
  });
});
