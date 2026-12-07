import type { FeedCandidate } from "@/lib/types";

const KNOWN: [RegExp, string][] = [
  [/wikipedia\.org$/, "Wikipedia"],
  [/youtube\.com$|youtu\.be$/, "YouTube"],
  [/github\.com$/, "GitHub"],
  [/medium\.com$/, "Medium"],
  [/khanacademy\.org$/, "Khan Academy"],
  [/3blue1brown\.com$/, "3Blue1Brown"],
  [/news\.ycombinator\.com$/, "Hacker News"],
  [/stackoverflow\.com$/, "Stack Overflow"],
  [/freecodecamp\.org$/, "freeCodeCamp"],
];

/** A short, human source name for a card ("arXiv paper", "Wikipedia"); never ids or licenses. */
export function sourceLabel(it: Pick<FeedCandidate, "source" | "url" | "type">): string {
  if (it.source === "arxiv") return "arXiv paper";
  if (it.source === "hn") return "Hacker News";
  if (it.source === "youtube") return "YouTube";
  if (it.source.startsWith("github:")) return "Curated list";
  let host = "";
  try { host = new URL(it.url).hostname.replace(/^www\./, ""); } catch { return it.type; }
  return KNOWN.find(([re]) => re.test(host))?.[1] ?? host;
}
