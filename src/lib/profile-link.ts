import { config } from "@/lib/config";
import { fetchPageText } from "@/lib/connectors/crawl";
import { PLATFORMS } from "@/lib/platforms";
import type { Platform } from "@/lib/types";

/**
 * Profile import from a link: the user pastes their public profile URL and Primer reads it, instead of copy-pasting.
 * SSRF: only the platform's own site (its registry URL's domain and subdomains, over https) is ever requested, and every
 * redirect is re-checked. Order: GitHub's public API → a plain fetch → a rendered page (crawl4ai sidecar, else headless
 * Chrome through playwright-core where Chrome is installed). Pages behind a sign-in wall (LinkedIn usually) are refused
 * with the platform's export route instead.
 */
export type LinkResult = { text: string } | { error: string; code: "bad_link" | "login_wall" | "unreadable" };

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MAX_HTML = 3_000_000;
const MIN_TEXT = 200;

const siteOf = (p: Platform) => new URL(PLATFORMS[p].url).hostname.replace(/^www\./, "");
/** The https URL if it points at this platform's own site, else null. */
export function profileUrl(p: Platform, raw: string): URL | null {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); } catch { return null; }
  const site = siteOf(p), host = u.hostname.toLowerCase();
  if (u.protocol === "http:") u.protocol = "https:";
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  return host === site || host.endsWith(`.${site}`) ? u : null;
}

// Sign-in walls: the page answered, but with a login form instead of the profile.
const WALL = /authwall|sign in to (?:view|see)|join (?:linkedin|now) to see|log ?in to (?:view|continue|see)|please (?:log|sign) in/i;

/** Readable text of an HTML page: title, meta descriptions, JSON-LD values, then the body with blocks as lines. */
export function htmlToText(html: string): string {
  const meta = [...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:description|og:title|og:description|profile:[\w:]+)["'][^>]*>/gi)]
    .map((m) => m[0].match(/content=["']([^"']*)["']/i)?.[1] ?? "").filter(Boolean);
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => {
    try { return ldStrings(JSON.parse(m[1])); } catch { return []; }
  });
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  const body = html
    .replace(/<(script|style|noscript|svg|template|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article|header|footer|dd|dt)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return [title, ...meta, ...ld, body].map(decode).join("\n")
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean)
    .filter((l, i, a) => a.indexOf(l) === i).join("\n");
}
const ldStrings = (v: unknown): string[] =>
  typeof v === "string" ? (v.length > 1 && !/^https?:/.test(v) ? [v] : []) : Array.isArray(v) ? v.flatMap(ldStrings)
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => (k.startsWith("@") ? [] : ldStrings(x))) : [];
const decode = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

/** GitHub: the public API, written as "Label: value" lines the GitHub entry's parser knows. */
async function github(u: URL): Promise<LinkResult> {
  const login = u.pathname.split("/").filter(Boolean)[0];
  if (!login || !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(login)) return { error: "Use your profile link, like https://github.com/your-username.", code: "bad_link" };
  const headers = { accept: "application/vnd.github+json", "user-agent": "primer", ...(config.GITHUB_TOKEN ? { authorization: `Bearer ${config.GITHUB_TOKEN}` } : {}) };
  const get = (path: string) => fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  const res = await get(`/users/${login}`);
  if (res.status === 404) return { error: "There's no GitHub user with that name.", code: "bad_link" };
  if (!res.ok) return { error: "GitHub didn't answer. Try again in a minute.", code: "unreadable" };
  const user = (await res.json()) as Record<string, string | number | null>;
  type Repo = { name: string; description: string | null; language: string | null; stargazers_count: number; fork: boolean };
  const repos = ((await (await get(`/users/${login}/repos?sort=updated&per_page=30`)).json().catch(() => [])) as Repo[])
    .filter((r) => !r.fork).sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, 6);
  const readme = await fetch(`https://raw.githubusercontent.com/${login}/${login}/HEAD/README.md`, { signal: AbortSignal.timeout(15_000) })
    .then((r) => (r.ok ? r.text() : "")).catch(() => "");
  const line = (label: string, v: unknown) => (v ? [`${label}: ${String(v).replace(/\s+/g, " ").trim()}`] : []);
  return { text: [
    ...line("Name", user.name ?? login), ...line("Bio", user.bio), ...line("Location", user.location), ...line("Website", user.blog),
    ...line("Company", user.company),
    ...line("Pinned repositories", repos.map((r) => `${r.name}${r.description ? ` (${r.description})` : ""}${r.language ? ` [${r.language}]` : ""}`).join("; ")),
    ...(readme.trim() ? ["Profile README:", readme.slice(0, 6000)] : []),
  ].join("\n") };
}

/** Plain GET, following up to 3 redirects that stay on the platform's site. */
async function plain(p: Platform, start: URL): Promise<{ text: string; wall: boolean } | null> {
  let u = start;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(u, { redirect: "manual", headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location") && profileUrl(p, new URL(res.headers.get("location")!, u).toString());
      if (!next) return { text: "", wall: /login|signin|authwall/i.test(res.headers.get("location") ?? "") };
      u = next;
      continue;
    }
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "")) return { text: "", wall: res.status === 999 || res.status === 401 || res.status === 403 };
    const html = (await res.text()).slice(0, MAX_HTML);
    const text = htmlToText(html);
    return { text, wall: WALL.test(html.slice(0, 200_000)) };
  }
  return null;
}

/** Headless Chrome (playwright-core): CHROME_PATH (the Docker image's Chromium), else an installed Google Chrome. Same-site only. */
async function rendered(p: Platform, u: URL): Promise<{ text: string; wall: boolean } | null> {
  const mod = "playwright-core";
  const pw = await (import(/* webpackIgnore: true */ mod) as Promise<typeof import("playwright-core")>).catch(() => null);
  const browser = await pw?.chromium.launch(config.CHROME_PATH ? { executablePath: config.CHROME_PATH } : { channel: "chrome" }).catch(() => null);
  if (!browser) return null;
  try {
    const page = await (await browser.newContext({ userAgent: UA })).newPage();
    await page.goto(u.toString(), { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    if (!profileUrl(p, page.url())) return { text: "", wall: true }; // redirected off the site (a login page elsewhere)
    const text = await page.evaluate(() => document.body?.innerText ?? "");
    return { text, wall: WALL.test(text.slice(0, 5000)) || /login|signin|authwall/i.test(new URL(page.url()).pathname) };
  } catch {
    return null;
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function readProfileLink(p: Platform, raw: string): Promise<LinkResult> {
  const u = profileUrl(p, raw);
  if (!u) return { error: `Use a link to your ${PLATFORMS[p].name} profile (it starts with ${PLATFORMS[p].url}).`, code: "bad_link" };
  if (p === "github") return github(u);
  let wall = false;
  const a = await plain(p, u);
  if (a && a.text.length >= MIN_TEXT && !a.wall) return { text: a.text };
  wall ||= !!a?.wall;
  const c = await fetchPageText(u.toString(), 20_000);
  if (c && !WALL.test(c.slice(0, 2000))) return { text: c };
  const b = await rendered(p, u);
  if (b && b.text.length >= MIN_TEXT && !b.wall) return { text: b.text };
  wall ||= !!b?.wall;
  const pdf = PLATFORMS[p].import.includes("linkedin-pdf");
  if (wall) return { code: "login_wall", error: pdf
    ? `${PLATFORMS[p].name} only shows full profiles to signed-in members, so Primer can't read it from the link. On your profile choose More, then Save to PDF, and upload that file instead.`
    : `${PLATFORMS[p].name} only shows that page to signed-in members. Paste your profile text instead.` };
  return { code: "unreadable", error: `We couldn't read that page. Check the link is public, or paste your profile text instead.` };
}
