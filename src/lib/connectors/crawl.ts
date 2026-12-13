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

const BOT = "primer"; // robots.txt token; the User-Agent below names it
const UA = `${BOT}/0.1 (self-hosted learning feed)`;
const robotsCache = new Map<string, Promise<string>>();

/**
 * robots.txt decision for a path: rules of the group naming `primer`, else the `*` group; the longest matching
 * Allow/Disallow prefix wins (Allow on a tie). `*` and `$` in rules are honoured. Pure.
 */
export function robotsAllows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: [boolean, string][] }[] = [];
  let open = false; // consecutive User-agent lines share one group
  for (const raw of robots.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").match(/^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const [key, val] = [m[1].toLowerCase(), m[2]];
    if (key === "user-agent") {
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(val.toLowerCase());
      open = true;
    } else if ((key === "allow" || key === "disallow") && groups.length) {
      open = false;
      if (val) groups.at(-1)!.rules.push([key === "allow", val]);
    } else open = false;
  }
  const group = groups.find((g) => g.agents.some((a) => a !== "*" && BOT.startsWith(a))) ?? groups.find((g) => g.agents.includes("*"));
  let best: [boolean, number] = [true, -1];
  for (const [allow, rule] of group?.rules ?? []) {
    const re = new RegExp(`^${rule.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}`);
    if (re.test(path) && (rule.length > best[1] || (rule.length === best[1] && allow))) best = [allow, rule.length];
  }
  return best[0];
}

/** Plain GET of a public page: robots.txt checked, redirects re-checked (max 3, no cookies, so never behind a login). */
async function plainPageText(url: string, maxChars: number): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  for (let hop = 0; hop < 4; hop++) {
    if (!isPublicWebUrl(u.toString())) return null;
    const origin = u.origin;
    if (!robotsCache.has(origin)) {
      robotsCache.set(origin, fetch(`${origin}/robots.txt`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(5_000) })
        .then((r) => (r.ok ? r.text() : r.status >= 500 ? "User-agent: *\nDisallow: /" : "")) // 5xx: treat as "keep out"
        .catch(() => "User-agent: *\nDisallow: /"));
    }
    if (!robotsAllows(await robotsCache.get(origin)!, u.pathname + u.search)) return null;
    const res = await fetch(u, { redirect: "manual", headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      u = new URL(res.headers.get("location")!, u);
      continue;
    }
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "")) return null;
    const { htmlToText } = await import("../profile-link"); // lazy: profile-link imports this module
    const text = cleanSourceText(htmlToText((await res.text()).slice(0, 2_000_000))).replace(/\s+/g, " ").trim();
    return text.length > 200 ? text.slice(0, maxChars) : null;
  }
  return null;
}

/** A page's readable text: the crawl4ai sidecar when it runs, else a plain robots-respecting fetch. null = unreadable. */
export async function readPage(url: string, maxChars = 4000): Promise<string | null> {
  return (await fetchPageText(url, maxChars)) ?? (await plainPageText(url, maxChars).catch(() => null));
}
