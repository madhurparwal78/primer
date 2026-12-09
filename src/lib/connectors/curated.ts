import { config } from "../config";
import type { RawItem } from "../types";

// license "" = no license file in the repo: we keep only titles, links and section names (no copied descriptions).
export const CURATED_SOURCES = [
  // Google's public code-review guides (CC BY 3.0): the reviewer's and the author's guide pages.
  { repo: "google/eng-practices", path: "review/reviewer/index.md", license: "CC-BY-3.0", branch: "master" },
  { repo: "google/eng-practices", path: "review/developer/index.md", license: "CC-BY-3.0", branch: "master" },
  { repo: "EbookFoundation/free-programming-books", path: "books/free-programming-books-subjects.md", license: "CC-BY-4.0", branch: "main" },
  { repo: "EbookFoundation/free-programming-books", path: "courses/free-courses-en.md", license: "CC-BY-4.0", branch: "main" },
  { repo: "codecrafters-io/build-your-own-x", path: "README.md", license: "", branch: "main" },
  { repo: "jwasham/coding-interview-university", path: "README.md", license: "CC-BY-SA-4.0", branch: "main" },
  { repo: "donnemartin/system-design-primer", path: "README.md", license: "CC-BY-4.0", branch: "master" },
  { repo: "vinta/awesome-python", path: "README.md", license: "CC-BY-4.0", branch: "master" },
  { repo: "trimstray/the-book-of-secret-knowledge", path: "README.md", license: "MIT", branch: "master" },
  { repo: "ossu/computer-science", path: "README.md", license: "MIT", branch: "master" },
  { repo: "Shubhamsaboo/awesome-llm-apps", path: "README.md", license: "Apache-2.0", branch: "main" },
  { repo: "yangshun/tech-interview-handbook", path: "README.md", license: "MIT", branch: "main" },
  { repo: "ripienaar/free-for-dev", path: "README.md", license: "", branch: "master" },
  { repo: "papers-we-love/papers-we-love", path: "README.md", license: "", branch: "main" },
  { repo: "mtdvio/every-programmer-should-know", path: "README.md", license: "CC-BY-4.0", branch: "master" },
  { repo: "DopplerHQ/awesome-interview-questions", path: "README.md", license: "", branch: "master" },
  { repo: "rohitg00/ai-engineering-from-scratch", path: "README.md", license: "MIT", branch: "main" },
  { repo: "Asabeneh/30-Days-Of-Python", path: "readme.md", license: "", branch: "master" },
  { repo: "sdmg15/Best-websites-a-programmer-should-visit", path: "README.md", license: "MIT", branch: "master" },
  // Interview banks (parse counts checked live 2026-12: 33 / 133 / 948 links). b7leung/MLE-Flashcards (GPL-3.0) is not
  // listed: its Q/A lives in .pptx decks and its README has no list links.
  { repo: "kdn251/interviews", path: "README.md", license: "MIT", branch: "master" },
  { repo: "Olshansk/interview", path: "README.md", license: "WTFPL", branch: "master" },
  { repo: "PavelGrigoryevDS/awesome-data-analysis", path: "README.md", license: "CC0-1.0", branch: "main" },
];

const TOC = /contents|index|table of contents/i; // checked on the deepest heading only (free-for-dev puts "# Table of Contents" as an h1)
const SPONSOR = /sponsor/i;
const BADGE = /shields\.io|badge|img\.shields|travis-ci|circleci|codecov/i;
const LINK = /^\s*[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)(.*)$/;
const TABLE_LINK = /^\s*\|?\s*(?:\d+\s*\|\s*)?\[([^\]]+)\]\(([^)\s]+)\)\s*\|(.*)$/; // first cell of a table row, or after a number cell (ossu, 30-Days-Of-Python)
const HTML_LINK = /<a href="(https?:\/\/[^"]+)"[^>]*>(.*?)<\/a>(.*)$/; // html list lines (e.g. book-of-secret-knowledge)
const stripMd = (s: string) =>
  s.replace(/&[a-z]+;/g, " ").replace(/\[\[?TOC\]\]?/g, "").replace(/\[?!\[[^\]]*\]\([^)]*\)(?:\]\([^)]*\))?/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "").replace(/<[^>]*>/g, "").replace(/^[\s\-–—:|]+/, "").replace(/\s+/g, " ").trim();

/**
 * A curated card's own description: without the list's heading path ("Awesome Python > Projects: "), a leading
 * "Curated list:" and the repeated title. Older rows stored "<path>: <title> <description>" as the summary. Pure.
 */
export function stripBreadcrumb(text: string, title: string): string {
  let t = text.replace(/^\s*curated list:?\s*/i, "");
  const at = t.toLowerCase().indexOf(`: ${title.toLowerCase()}`);
  if (at >= 0) t = t.slice(at + 2);
  else t = t.replace(/^(?:[^>\n]*? > )+[^:\n]*?:\s+/, "");
  // Drop a leading title only when a separator follows it: "requests - HTTP for Humans", not "Foo is a library".
  if (title && t.toLowerCase().startsWith(title.toLowerCase()) && /^\s*(?:[-–—:|,.]|$)/.test(t.slice(title.length))) t = t.slice(title.length);
  return t.replace(/^[\s\-–—:|,.]+/, "").trim();
}

// base: resolves relative links (e.g. ossu course pages) to GitHub blob URLs; without it they are skipped.
export function parseMarkdownLinks(md: string, source: string, license: string, base?: string): RawItem[] {
  const out: RawItem[] = [];
  const headings: string[] = [];
  let fenced = false;
  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const h = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (h) {
      headings.length = h[1].length - 1;
      headings[h[1].length - 1] = stripMd(h[2].replace(/\(#[^)]*\)/g, ""));
      continue;
    }
    const html = line.match(HTML_LINK);
    const m = line.match(LINK) ?? line.match(TABLE_LINK) ?? (html && [html[0], html[2], html[1], html[3]]);
    if (!m || TOC.test(headings.filter(Boolean).at(-1) ?? "") || headings.some((x) => x && SPONSOR.test(x))) continue;
    const [, rawTitle, href, rest] = m;
    if (href.startsWith("#") || (!/^https?:\/\//.test(href) && !base)) continue;
    const url = /^https?:\/\//.test(href) ? href : new URL(href, base).toString();
    if (rawTitle.startsWith("!") || BADGE.test(url)) continue;
    const title = stripMd(rawTitle);
    if (!title) continue;
    const topicHint = headings.filter(Boolean).join(" > ");
    const desc = license ? stripMd(rest) : ""; // unlicensed list: never copy its prose
    out.push({
      type: "resource", url, title, curated: true, topicHint, source, license: license || undefined, attribution: `via ${source.replace(/^github:/, "")}`,
      // text keeps the heading path (embedding and topic matching); the card shows only the description.
      text: `${topicHint}: ${title}${desc ? ` ${desc}` : ""}`.slice(0, 1500), summary: desc.slice(0, 1500),
    });
  }
  return out;
}

export async function fetchCurated(src: (typeof CURATED_SOURCES)[number]): Promise<RawItem[]> {
  const headers: Record<string, string> = config.GITHUB_TOKEN ? { Authorization: `Bearer ${config.GITHUB_TOKEN}` } : {};
  for (const branch of [src.branch, "master"]) {
    const res = await fetch(`https://raw.githubusercontent.com/${src.repo}/${branch}/${src.path}`, { headers });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`GitHub ${res.status} ${src.repo}`);
    return parseMarkdownLinks(await res.text(), `github:${src.repo}`, src.license, `https://github.com/${src.repo}/blob/${branch}/${src.path.replace(/[^/]*$/, "")}`);
  }
  throw new Error(`GitHub 404 ${src.repo}/${src.path}`);
}
