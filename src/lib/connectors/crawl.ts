import { cleanSourceText } from "../rag";
import { config } from "../config";
import { canonicalUrl } from "../url";

/**
 * Only public web pages may be crawled: URLs come from search results (untrusted), and the sidecar sits on the
 * docker network, so IP literals, localhost and internal-looking hosts are refused (SSRF).
 */
export function isPublicWebUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return false; // no bare names, IPv6/IPv4 literals
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(host);
}

/**
 * Optional crawl4ai sidecar (docker compose --profile search): fetches a page's main content as markdown so web
 * articles get summarized from real text instead of a search snippet. Respects robots.txt (crawl4ai refuses with
 * 403). Returns null when disabled, refused, or on any failure.
 */
export async function fetchPageText(url: string, maxChars = 4000): Promise<string | null> {
  if (!config.CRAWL4AI_URL || !isPublicWebUrl(url)) return null;
  try {
    const res = await fetch(`${config.CRAWL4AI_URL}/crawl`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(config.CRAWL4AI_API_TOKEN ? { authorization: `Bearer ${config.CRAWL4AI_API_TOKEN}` } : {}) },
      body: JSON.stringify({
        urls: [canonicalUrl(url)],
        // Without a content filter crawl4ai (0.9.x) returns an empty fit_markdown and only the raw page (nav, login boxes,
        // footers). PruningContentFilter keeps the main content; shape verified against the running 0.9.6 /crawl.
        crawler_config: {
          type: "CrawlerRunConfig",
          params: {
            check_robots_txt: true, cache_mode: "enabled",
            markdown_generator: {
              type: "DefaultMarkdownGenerator",
              params: { content_filter: { type: "PruningContentFilter", params: { threshold: 0.48, threshold_type: "dynamic", min_word_threshold: 10 } } },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const r = ((await res.json()) as { results?: { success?: boolean; markdown?: { fit_markdown?: string; raw_markdown?: string } }[] }).results?.[0];
    if (!r?.success) return null;
    const md = r.markdown?.fit_markdown || r.markdown?.raw_markdown || "";
    const text = cleanSourceText(md).replace(/\s+/g, " ").trim();
    return text.length > 200 ? text.slice(0, maxChars) : null;
  } catch {
    return null; // a page we can't read just keeps its search snippet
  }
}
