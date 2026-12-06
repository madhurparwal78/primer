// Pure retrieval/ranking helpers shared by research, feed and search. No DB, no LLM.
import { cosine } from "@/lib/embed";
import type { ConnectorName, Level, PlannedQuery, StoredTopic } from "@/lib/types";

/** Every relevance knob in one place (cosine sims are for MiniLM-L6 normalized vectors). */
export const REL = {
  VEC: 0.5,               // relevant on vector similarity alone
  HYBRID_VEC: 0.42,       // ...or this sim plus a lexical/FTS topic-term match
  SEARCH_VEC: 0.45,       // hybridSearch drops vector-only hits below this
  DUP: 0.92,              // near-duplicate cosine within a topic
  MMR_RESEARCH: 0.7,
  MMR_FEED: 0.75,
  PER_TOPIC_CAP: 10,      // new items kept per topic per run
  FRESH_PER_TOPIC: 6,     // extra recent (≤30 days) items kept per topic beyond the cap
  FETCH_PER_CONNECTOR: 12,
  LIBRARY_K: 50,          // library candidates examined per topic
} as const;

export const STOP = new Set(
  ("about above after again also among another because been before being below between both could does doing down during each " +
   "either every from further have having here into itself just like more most much must only other over same should some such " +
   "than that their them then there these they this those through under until upon very want were what when where which while " +
   "whom will with within without would your yours learn learning introduction intro guide tutorial tutorials basics basic beginner " +
   "beginners intermediate advanced course courses overview using used make free best")
    .split(" "),
);

/** Lowercase non-stopword tokens of length >= 4. */
export function terms(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 4 && !STOP.has(w)));
}

export const topicText = (t: Pick<StoredTopic, "name" | "phrases">) => [t.name, ...t.phrases].join(" ");

export function lexicalMatch(topicTerms: Set<string>, text: string): boolean {
  for (const w of terms(text)) if (topicTerms.has(w)) return true;
  return false;
}

export const isRelevant = (sim: number, lexical: boolean) => sim >= REL.VEC || (sim >= REL.HYBRID_VEC && lexical);

/** Small models answer on 1–5 or 1–10 scales; map to 0..1 instead of failing. */
export function normalizeQuality(q: number): number {
  if (!Number.isFinite(q)) return 0;
  if (q > 1 && q <= 5) q /= 5;
  else if (q > 5 && q <= 10) q /= 10;
  return Math.min(1, Math.max(0, q));
}

export function normalizeLevel(d: unknown, fallback: Level): Level {
  const s = typeof d === "string" ? d.trim().toLowerCase() : "";
  return s === "beginner" || s === "intermediate" || s === "advanced" ? s : fallback;
}

/** First ~maxWords words, cut back to the last full sentence when one ends in the back two thirds. */
export function extractiveSummary(text: string, maxWords = 50): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  const cut = words.slice(0, maxWords).join(" ");
  if (/[.!?]$/.test(cut)) return cut;
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > cut.length / 3 ? cut.slice(0, end + 1) : `${cut}…`;
}

export type Quiz = { question: string; choices: string[]; answerIndex: number; explanation?: string };

/** Keep a quiz only if it is well-formed and its correct answer is grounded in the source text. */
/**
 * Small models sometimes attach a summary to the wrong batch index. A real summary of an abstract shares most of
 * its content words with it; require >= 35% (and >= 2) of the summary's terms to appear in the item's own text.
 */
export function groundedSummary(summary: string, source: string): boolean {
  const s = terms(summary);
  if (s.size === 0) return false;
  const src = terms(source);
  let shared = 0;
  for (const w of s) if (src.has(w)) shared++;
  return shared >= Math.min(2, s.size) && shared / s.size >= 0.35;
}

export function groundedQuiz(quiz: Quiz | null | undefined, source: string): Quiz | null {
  if (!quiz?.question?.trim() || !Array.isArray(quiz.choices)) return null;
  const choices = quiz.choices.map((c) => String(c).trim());
  if (choices.length < 2 || choices.length > 5 || choices.some((c) => !c)) return null;
  if (new Set(choices.map((c) => c.toLowerCase())).size !== choices.length) return null;
  if (!Number.isInteger(quiz.answerIndex) || quiz.answerIndex < 0 || quiz.answerIndex >= choices.length) return null;
  if (!lexicalMatch(terms(source), choices[quiz.answerIndex])) return null;
  return { question: quiz.question.trim(), choices, answerIndex: quiz.answerIndex, explanation: quiz.explanation ?? "" };
}

/**
 * Source diversity is enforced here, not by the LLM: every phrase goes to every enabled connector.
 * Phrases are interleaved across topics so the per-connector cap never starves later topics.
 */
export function fanOut(topics: Pick<StoredTopic, "name" | "phrases">[], connectors: ConnectorName[], perConnector: number): PlannedQuery[] {
  const phrases: { q: string; topic: string }[] = [];
  for (let j = 0; topics.some((t) => j < t.phrases.length); j++) {
    for (const t of topics) if (j < t.phrases.length) phrases.push({ q: t.phrases[j], topic: t.name });
  }
  return connectors.flatMap((source) => phrases.slice(0, perConnector).map((p) => ({ ...p, source })));
}

/**
 * Maximal Marginal Relevance: greedily pick argmax λ·score − (1−λ)·maxSim(picked).
 * `dup` drops candidates whose cosine to a picked item exceeds it; `allow` is a soft constraint
 * (ignored when nothing else is left). Items without a vector have maxSim 0.
 */
export function mmr<T>(
  items: T[],
  k: number,
  o: { score: (t: T) => number; vec: (t: T) => number[] | undefined; lambda: number; dup?: number; allow?: (t: T, picked: T[]) => boolean },
): T[] {
  const pool = items.map((t) => ({ t, s: o.score(t), v: o.vec(t), max: 0 }));
  const out: T[] = [];
  while (out.length < k && pool.length) {
    let best = -1;
    for (const strict of o.allow ? [true, false] : [false]) {
      let bestVal = -Infinity;
      pool.forEach((p, i) => {
        if (strict && !o.allow!(p.t, out)) return;
        const val = o.lambda * p.s - (1 - o.lambda) * p.max;
        if (val > bestVal) { bestVal = val; best = i; }
      });
      if (best !== -1) break;
    }
    const [picked] = pool.splice(best, 1);
    out.push(picked.t);
    if (!picked.v) continue;
    for (let i = pool.length - 1; i >= 0; i--) {
      const p = pool[i];
      if (p.v) p.max = Math.max(p.max, cosine(p.v, picked.v));
      if (o.dup !== undefined && p.max > o.dup) pool.splice(i, 1);
    }
  }
  return out;
}

/** goals.topics without server-only embeddings — use before returning topics from an API route. */
export const publicTopics = (topics: StoredTopic[]) => topics.map(({ embedding: _e, ...t }) => t);

/** Cut to ≤ max chars at a word boundary (adds "…" when cut). */
export function clip(s: string, max: number): string {
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.lastIndexOf(" ", max - 1);
  return `${s.slice(0, cut > max / 2 ? cut : max - 1)}…`;
}

const sentences = (text: string) => text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);

/** LLM key points: one line each, ≤160 chars, each must share a non-stopword token with the source; max 4. */
export function groundedPoints(points: unknown, source: string): string[] {
  if (!Array.isArray(points)) return [];
  const src = terms(source);
  return points
    .map((p) => clip(String(p), 160))
    .filter((p) => p && lexicalMatch(src, p))
    .slice(0, 4);
}

/** No-LLM card text: about = first sentence (≤140), keyPoints = up to 2 sentences (≤160 each), learn = null. */
export function fallbackCard(text: string): { about: string | null; learn: null; keyPoints: string[] } {
  const s = sentences(text);
  return { about: s[0] ? clip(s[0], 140) : null, learn: null, keyPoints: s.slice(0, 2).map((x) => clip(x, 160)) };
}

/** Optional one-liner from the LLM: single line, ≤200 chars, null when empty. */
export const oneLine = (s: unknown) => (typeof s === "string" && s.trim() ? clip(s, 200) : null);

/** How-to steps: one line each, ≤90 chars, grounded like key points; null unless ≥3 survive (max 6). */
export function groundedFlow(steps: unknown, source: string): string[] | null {
  if (!Array.isArray(steps)) return null;
  const src = terms(source);
  const kept = steps.map((p) => clip(String(p), 90)).filter((p) => p && lexicalMatch(src, p)).slice(0, 6);
  return kept.length >= 3 ? kept : null;
}

/** Small models emit "K:ubernetes", stray spaces and punctuation: fix before using a topic name. */
export const cleanTopicName = (s: string) =>
  s.replace(/(\p{L}):(\p{L})/gu, "$1$2").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#)]+$/gu, "").trim();

const ROLES = ["concept", "visual", "example", "deep", "news"] as const;
export const normalizeRole = (r: unknown): (typeof ROLES)[number] | null => {
  const s = typeof r === "string" ? r.trim().toLowerCase() : "";
  return (ROLES as readonly string[]).includes(s) ? (s as (typeof ROLES)[number]) : null;
};

/** Objectives: 2-3 one-line, verb-first, measurable statements. */
export const cleanObjectives = (xs: unknown): string[] =>
  (Array.isArray(xs) ? xs : []).map((x) => clip(String(x), 120).replace(/^[-*\d.)\s]+/, "")).filter((x) => /^\p{L}/u.test(x)).slice(0, 3);

// ponytail: keyword heuristics; a plan-level flag per topic would cost prompt tokens on every run.
/** Topics where a diagram/math animation clearly helps (Manim is only requested for these). */
export const isVisualTopic = (text: string) =>
  /\b(math\w*|algebra|calculus|geometr\w*|trigonometr\w*|probabilit\w*|statistic\w*|linear|vectors?|matri(x|ces)|graphs?|functions?|derivatives?|integrals?|equations?|fourier|transforms?|gradients?|neural|backprop\w*|physics|wave\w*|orbit\w*|circuits?|signals?|algorithms?|sorting|recursion|convolution\w*|attention|embeddings?|regression|optimi[sz]\w*)\b/i.test(text);
/** Research-y topics justify arXiv even for beginners. */
export const isResearchyTopic = (text: string) =>
  /\b(research|papers?|theor(y|ies|etical)|proofs?|state[- ]of[- ]the[- ]art|sota|frontier|novel|advances|benchmarks?)\b/i.test(text);
/** Beginners get more accessible sources: encyclopedia intros, videos/explainers and curated guides rank higher. */
export const sourceBoost = (level: string, it: { source: string; type: string; curated?: boolean }) =>
  level === "beginner" && (it.source === "wikipedia" || it.type === "video" || it.source.startsWith("youtube") || it.curated) ? 0.05 : 0;

// Site chrome that is never learning content. Phrases, not single words: "register", "cookie", "account" and "menu"
// are legitimate in CPU, baking, accounting or restaurant topics, so only their navigation/marketing forms match.
const BOILERPLATE = [
  /\b(log ?in|log ?out|sign[ -]?(in|up|out)|forgot (your )?password|remember (me|password)|reset (your )?password|account login|my ?account)\b/i,
  /\bcreat(e|ing) (an |your |a free |a )?(\w+ )?account\b|\bregister (now|for|today|here|free)\b|\bregistration (is )?(open|required)\b/i,
  /\bmanage your (professional )?(profile|account|credentials?|subscriptions?|preferences)\b/i,
  /\b(we use cookies|cookies? (policy|settings|preferences|consent)|accept (all )?cookies|cookies to (improve|enhance|personali[sz]e))\b/i,
  /\b(subscribe (to|now|for|today)|newsletter|unsubscribe|join our (mailing list|community))\b/i,
  /\b(privacy policy|terms (of (use|service))|terms (&|and) conditions|all rights reserved|cookie notice)\b|©|\(c\) ?\d{4}/i,
  /\b(share (on|this|via|article)|follow us|advertisement|sponsored content|skip to (main )?content|main menu|toggle (navigation|menu)|back to top|click here|start your journey|book a (demo|call)|free trial|contact us|download (now|the app)|related (articles|posts)|you may also like|leave a (comment|reply))\b/i,
  /(^|\s)[×✕✖](\s|$)/,
];
export const isBoilerplate = (s: string) => BOILERPLATE.some((re) => re.test(s));

/** A sentence that is site chrome: boilerplate phrase, mostly symbols/numbers, or a nav-style Title Case run. */
export function isChromeSentence(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  const caps = words.filter((w) => /^\p{Lu}/u.test(w)).length;
  return isBoilerplate(s) ||
    letters / Math.max(1, s.replace(/\s/g, "").length) < 0.6 || // urls, tables, numbers
    (words.length >= 4 && caps / words.length >= 0.8 && !/[.!?]$/.test(s.trim())); // "Home About Programs Contact"
}

/**
 * Keep only learning content from any source text (connector snippets, crawled pages, Wikipedia): strip markdown
 * syntax, then drop boilerplate sentences, symbol/number-heavy lines, nav-style Title Case runs, tiny fragments and
 * repeats. Line breaks are kept between surviving lines.
 */
export function cleanSourceText(text: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, " ")
      .replace(/^[\s#>*+\-|]+/, "").replace(/[*`]/g, "").replace(/\|/g, " ").replace(/\s+/g, " ").trim();
    if (!line) continue;
    const kept = line.split(/(?<=[.!?])\s+/).filter((s) => {
      const key = s.toLowerCase();
      if (seen.has(key) || isChromeSentence(s)) return false;
      seen.add(key);
      return true;
    });
    const joined = kept.join(" ");
    // Very short fragments (a lone "Menu", "Share") only survive when they are all there is (e.g. a bare HN title).
    if (joined.split(" ").length >= 3 || (out.length === 0 && text.split(/\n+/).filter((l) => l.trim()).length === 1 && joined)) out.push(joined);
  }
  return out.join("\n");
}

type CardText = { summary: string; about: string | null; learn: string | null; keyPoints: string[]; flow: string[] | null };
/**
 * Final gate before storing a card: drop summary sentences, about/learn lines, key points and flows that are still
 * site chrome. null when no learning content is left (the item is not stored).
 */
export function gateCard<T extends CardText>(c: T): T | null {
  const summary = c.summary.split(/(?<=[.!?])\s+/).filter((x) => x.trim() && !isChromeSentence(x)).join(" ").trim();
  const keyPoints = c.keyPoints.filter((p) => !isChromeSentence(p));
  const about = c.about && !isBoilerplate(c.about) ? c.about : null;
  const learn = c.learn && !isBoilerplate(c.learn) ? c.learn : null;
  const flow = c.flow?.some(isBoilerplate) ? null : c.flow;
  if (!summary && !keyPoints.length && !about) return null;
  return { ...c, summary, keyPoints, about, learn, flow };
}
