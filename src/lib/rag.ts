// Pure retrieval/ranking helpers shared by research, feed and search. No DB, no LLM.
import { cosine } from "@/lib/embed";
import type { ConnectorName, Level, PlannedQuery, StoredTopic } from "@/lib/types";
import { plainWords, sentences } from "@/lib/text";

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

// Words every interview/tutorial page shares: never evidence that an item is about a topic ("Node.js Interview
// Questions" is not about "Neural networks interview questions").
const GENERIC = new Set(("interview interviews question questions answer answers tutorial explained example examples top " +
  "list lists cheat sheet notes lecture lectures part chapter complete ultimate practice prep preparation tips concepts concept " +
  "fundamentals understanding machine data science").split(" "));
const stem = (w: string) => w.replace(/(ies)$/, "y").replace(/(sses|ches|shes|xes)$/, (m) => m.slice(0, -2)).replace(/(?<!s)s$/, "");
const stems = (text: string) => new Set([...terms(text)].filter((w) => !GENERIC.has(w)).map(stem));
const count = (re: RegExp, s: string) => (s.match(new RegExp(re.source, "gi")) ?? []).length;

// Homonyms: a topic word that means something else in another field. When the topic is in `ctx`, the item must use
// `need` vocabulary and not lean on `avoid` vocabulary (a data-structures "Trees" lecture is not "Trees and ensembles").
const HOMONYMS: { term: string; ctx?: RegExp; need: RegExp; avoid: RegExp }[] = [
  {
    term: "tree", ctx: /\b(ensembles?|forests?|boost\w*|decision|bagging|xgboost|gini|classifi\w*|regression|machine learning)\b/i,
    need: /\b(decision trees?|random forests?|ensembles?|boost\w*|bagging|gini|entropy|information gain|xgboost|lightgbm|classifi\w*|regression|overfit\w*|pruning)\b/i,
    avoid: /\b(binary (search )?trees?|bst|travers\w*|inorder|preorder|postorder|avl|red[- ]black|linked lists?|heaps?|tries?|b-trees?|leaf nodes?|subtrees?)\b/i,
  },
  {
    term: "neural",
    need: /\b(neural|neurons?|perceptrons?|deep learning|backprop\w*|activation|layers?|weights|gradient descent|cnns?|rnns?|transformers?)\b/i,
    avoid: /\b(node\.?js|nodejs|npm|express\.?js|javascript)\b/i,
  },
  {
    term: "kernel", ctx: /\b(svm|support vector|kernel trick|machine learning|rbf|classifi\w*)\b/i,
    need: /\b(svm|support vector|kernel trick|rbf|gaussian kernel|polynomial kernel|feature space|classifi\w*|machine learning)\b/i,
    avoid: /\b(linux|kernel modules?|syscalls?|system calls?|drivers?|operating systems?|scheduler|interrupts?)\b/i,
  },
];
// "supervised" not as part of un-/semi-/self-supervised.
const SUPERVISED = /(?<!semi-|self-|weakly )\bsupervised\b/;
const UNSUPERVISED = /\bunsupervised\b/;

/**
 * A topic's concepts as key-word sets: name parts split on and/or/&/,/slash/colon, and each search phrase minus the
 * goal-wide words (they don't tell this goal's topics apart: "python" in every phrase of a Python job's plan).
 */
export function conceptStems(topic: Pick<StoredTopic, "name" | "phrases">, goalWide: Set<string> = new Set()): Set<string>[] {
  const names = topic.name.split(/\s+(?:and|or|&|vs\.?|versus)\s+|[,/:;()]/i).map((p) => stems(p));
  const phrases = topic.phrases.map((p) => new Set([...stems(p)].filter((w) => !goalWide.has(w))));
  return [...names, ...phrases].filter((c) => c.size > 0);
}

/** Key words in at least half of a goal's topics (3+ topics): goal-wide, so no evidence for any one topic. */
export function goalWideStems(topics: Pick<StoredTopic, "name" | "phrases">[]): Set<string> {
  if (topics.length < 3) return new Set();
  const n = new Map<string, number>();
  for (const t of topics) for (const w of stems(`${t.name} ${t.phrases.join(" ")}`)) n.set(w, (n.get(w) ?? 0) + 1);
  return new Set([...n].filter(([, c]) => c >= Math.ceil(topics.length / 2)).map(([w]) => w));
}

// Curated lists that catalogue tools and services, not lessons: an entry is a card only when the learner's goal names
// that tool (the job asks for FastAPI → the fastapi entry), never as filler for a broad topic.
const TOOL_DIRECTORIES = /^github:(?:vinta\/awesome-python|ripienaar\/free-for-dev|trimstray\/the-book-of-secret-knowledge|Shubhamsaboo\/awesome-llm-apps)\b/i;
// A curated entry that presents itself as a product ("Explore cuDF as a data analysis tool", "A library providing…")
// is a tool, whatever list it came from; lessons, books and courses don't read like this.
const TOOL_BLURB = /\bas an? [\w\s.-]{0,40}\b(?:tool|library|framework|package|platform|service|app)\b|^\s*(?:an? )?(?:[\w.+-]+ ){0,4}(?:library|tool|framework|package|toolkit|sdk|platform|service|app)\b(?:\s+(?:for|that|to|providing|which)\b|[.,])/i;
/**
 * False for a tool the goal text (title, job description, topics) doesn't name: an entry of a tool directory, or a
 * curated entry whose blurb (about / learn / summary) presents it as a tool. Pure.
 */
export function toolNamed(source: string | null | undefined, title: string, goalText: string, blurb = ""): boolean {
  if (!TOOL_DIRECTORIES.test(source ?? "") && !blurb.split("\n").some((b) => TOOL_BLURB.test(b))) return true;
  const name = title.trim();
  if (name.length < 2) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(goalText);
}

/**
 * Per-topic relevance gate on an item's text (title first): it must share a term of the topic's name, phrases or
 * objectives (generic words like "interview"/"questions" never count, plurals match), pass homonym disambiguation for
 * the topic name, and not be about the contrasting topic (supervised examples under "Unsupervised learning"). Pure.
 */
export function topicFits(topic: Pick<StoredTopic, "name" | "phrases"> & { objectives?: string[] }, text: string, title = "", goalWide?: Set<string>): boolean {
  const core = stems(topic.name);
  const item = stems(`${title} ${text}`);
  // The item must carry at least half the key words of one of the topic's concepts: a part of its name ("Data
  // structures and algorithms" → "data structures" | "algorithms") or one of its search phrases. Objectives don't count,
  // and one stray shared word isn't enough: "Python" in an objective let any Python repo into "Data structures".
  const concepts = conceptStems(topic, goalWide);
  if (concepts.length && !concepts.some((c) => [...c].filter((w) => item.has(w)).length >= Math.ceil(c.size / 2))) return false;
  const ctxText = `${topic.name} ${topic.phrases.join(" ")} ${(topic.objectives ?? []).join(" ")}`;
  const all = `${title} ${text}`;
  for (const h of HOMONYMS) {
    if (!core.has(h.term) || (h.ctx && !h.ctx.test(ctxText))) continue;
    const n = count(h.need, all);
    if (!n || count(h.avoid, all) > n) return false;
  }
  const head = title || all.slice(0, 120);
  const sup = count(SUPERVISED, all), unsup = count(UNSUPERVISED, all);
  if (UNSUPERVISED.test(topic.name) && ((SUPERVISED.test(head) && !UNSUPERVISED.test(head)) || sup > 2 * unsup)) return false;
  if (SUPERVISED.test(topic.name) && !UNSUPERVISED.test(topic.name) && ((UNSUPERVISED.test(head) && !SUPERVISED.test(head)) || unsup > 2 * sup)) return false;
  return true;
}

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

/** Prompt rules every MCQ generator shares (research enrich, question top-ups). */
export const MCQ_RULES =
  "MCQ rules: exactly ONE correct choice, the others clearly wrong to an expert; the question is self-contained and " +
  "interview-style (apply, compare, choose, why, what happens if) and never refers to the text, article, passage, author " +
  "or what is 'mentioned'; distractors are plausible and the same type as the answer (all algorithms, all metrics, all " +
  "numbers…), never meta options like 'the dataset's name', 'all/none of the above'; choices do not overlap; never ask " +
  "'which X are…' or 'select all'.";

const MCQ_META_QUESTION = /\b(the|this) (text|article|passage|author|source|video|post|reading|excerpt|document)\b|\bmentioned\b|\baccording to\b|\bin the (above|given)\b/i;
const MCQ_MULTI = /\bselect all\b|\ball that apply\b|\b(choose|pick|select) (two|three|all)\b|\bwhich (of the following )?(\S+ ){0,4}(are|were|have been)\b/i;
const MCQ_META_CHOICE = /\b(data ?set'?s? name|name of the data ?set|the author|the title|the (text|article|passage)|none of the above|all of the above|both (of the above|[a-d] and [a-d]))\b/i;

/** Why an MCQ builds no interview skill (empty = fine): meta/text-bound question, multi-answer, meta or overlapping choices. Pure. */
export function quizProblems(quiz: Pick<Quiz, "question" | "choices" | "answerIndex">): string[] {
  const out: string[] = [];
  if (MCQ_META_QUESTION.test(quiz.question)) out.push("refers to the source text");
  if (MCQ_MULTI.test(quiz.question)) out.push("asks for several answers");
  const choices = quiz.choices.map((c) => String(c).trim());
  if (choices.some((c) => MCQ_META_CHOICE.test(c))) out.push("meta distractor");
  const norm = choices.map((c) => ` ${plainWords(c)} `);
  for (let i = 0; i < choices.length; i++) {
    for (let j = 0; j < choices.length; j++) {
      if (i === j) continue;
      const contained = norm[i].trim().length >= 2 && norm[j].includes(norm[i]);
      const close = terms(choices[i]).size >= 2 && terms(choices[j]).size >= 2 && jaccard(choices[i], choices[j]) > 0.6;
      if (contained || close) {
        out.push("overlapping choices");
        i = choices.length;
        break;
      }
    }
  }
  const ans = choices[quiz.answerIndex] ?? "";
  if (ans && choices.some((c, i) => i !== quiz.answerIndex && c.length > 20 && c.length > 3 * Math.max(ans.length, 6))) out.push("distractor of a different type");
  return out;
}

export function groundedQuiz(quiz: Quiz | null | undefined, source: string): Quiz | null {
  if (!quiz?.question?.trim() || !Array.isArray(quiz.choices)) return null;
  if (quizProblems(quiz).length) return null;
  const choices = quiz.choices.map((c) => String(c).trim());
  if (choices.length < 2 || choices.length > 5 || choices.some((c) => !c)) return null;
  if (new Set(choices.map((c) => c.toLowerCase())).size !== choices.length) return null;
  if (!Number.isInteger(quiz.answerIndex) || quiz.answerIndex < 0 || quiz.answerIndex >= choices.length) return null;
  if (!lexicalMatch(terms(source), choices[quiz.answerIndex])) return null;
  return { question: stripEmoji(quiz.question).trim(), choices: choices.map(stripEmoji), answerIndex: quiz.answerIndex, explanation: stripEmoji(quiz.explanation ?? "") };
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
// Emoji: pictographs (minus ©, ®, ™ and arrows, which are ordinary punctuation), skin tones, variation selectors, ZWJ,
// keycap combiners, regional-indicator flags and tag sequences. Letters of every script are untouched.
const EMOJI = /(?![©®™\u2190-\u21ff])\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\ufe0e\ufe0f\u200d\u20e3\u{e0020}-\u{e007f}]/gu;
/** Remove emoji; tidy the spaces they leave (and a leading separator like "📂 - Browse" → "Browse"). */
export function stripEmoji(s: string): string {
  const out = s.replace(EMOJI, "");
  return out === s ? s : out.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]*[-–—:|·•]?[ \t]+/gm, "").replace(/[ \t]+$/gm, "");
}

export function clip(s: string, max: number): string {
  s = stripEmoji(s).replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.lastIndexOf(" ", max - 1);
  return `${s.slice(0, cut > max / 2 ? cut : max - 1)}…`;
}

const normalizedSentences = (text: string) => sentences(text.replace(/\s+/g, " ").trim()).filter(Boolean);

// House style: marketing filler. Words that are also real technical terms (unlock, elevate, landscape) stay allowed.
const BAN_WORDS = ["delve", "unleash", "game-changer", "testament", "tapestry", "crucial", "skyrocket"];
const BAN_PHRASES = ["here's why", "let's dive in", "fast-paced world"];
export const BANNED = new RegExp(`\\b(?:${BAN_WORDS.join("|").replace(/-/g, "-?")})\\w*\\b|${BAN_PHRASES.join("|")}`, "i");
export const STYLE =
  `Style: address one beginner directly. Put the answer in the first sentence; do not tease. One idea per sentence, point ` +
  `first, start steps with a verb. Never use these words or phrases: ${[...BAN_WORDS, ...BAN_PHRASES].join(", ")}. No emoji, ` +
  `bold or italics. If a sentence states a count ("3 ways"), list exactly that many.`;

/** LLM key points: one line each, ≤160 chars, each must share a non-stopword token with the source and pass BANNED; max 4. */
export function groundedPoints(points: unknown, source: string): string[] {
  if (!Array.isArray(points)) return [];
  const src = terms(source);
  return points
    .map((p) => clip(String(p), 160))
    .filter((p) => p && !BANNED.test(p) && lexicalMatch(src, p))
    .slice(0, 4);
}

/** No-LLM card text: about = first sentence (≤140), keyPoints = up to 2 sentences (≤160 each), learn = null. */
export function fallbackCard(text: string): { about: string | null; learn: null; keyPoints: string[] } {
  const s = normalizedSentences(text);
  return { about: s[0] ? clip(s[0], 140) : null, learn: null, keyPoints: s.slice(0, 2).map((x) => clip(x, 160)) };
}

/** Optional one-liner from the LLM: single line, ≤200 chars, null when empty. */
export const oneLine = (s: unknown) => (typeof s === "string" && s.trim() ? clip(s, 200) : null);

/** How-to steps: one line each, ≤90 chars, grounded like key points; null unless ≥3 survive (max 6). */
export function groundedFlow(steps: unknown, source: string): string[] | null {
  if (!Array.isArray(steps)) return null;
  const src = terms(source);
  const kept = steps.map((p) => clip(String(p), 90)).filter((p) => p && !BANNED.test(p) && lexicalMatch(src, p)).slice(0, 6);
  return kept.length >= 3 ? kept : null;
}

/** Small models emit "K:ubernetes", stray spaces and punctuation: fix before using a topic name. */
export const cleanTopicName = (s: string) =>
  stripEmoji(s).replace(/(\p{L}):(\p{L})/gu, "$1$2").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#)]+$/gu, "").trim();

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
// Dropdown-menu arrows and nav entry points ("Start Here Courses ▼▲ Learn Java Collections").
const MENU = /[▼▲►▸▾▴◄◂▶◀⏷⏶»«]|\bstart here\b|\b(all )?courses\s*[▼▲»]|\bview all (courses|tutorials|articles)\b/i;

/** A sentence that is site chrome: boilerplate phrase, mostly symbols/numbers, or a nav-style Title Case run. */
export function isChromeSentence(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  const caps = words.filter((w) => /^\p{Lu}/u.test(w)).length;
  const capsRuns = words.filter((w) => /^\p{Lu}/u.test(w));
  const repeated = new Set(capsRuns.filter((w, i) => capsRuns.indexOf(w) !== i)).size; // "Learn Java … Learn Spring … Learn"
  return isBoilerplate(s) || MENU.test(s) ||
    (capsRuns.filter((w) => w === "Learn").length >= 2) || (words.length >= 6 && repeated >= 2 && caps / words.length >= 0.6) ||
    letters / Math.max(1, s.replace(/\s/g, "").length) < 0.7 || // urls, tables, numbers, symbol-heavy menus
    (words.length >= 4 && caps / words.length >= 0.8 && !/[.!?]$/.test(s.trim())); // "Home About Programs Contact"
}

/**
 * Keep only learning content from any source text (connector snippets, crawled pages, Wikipedia): strip markdown
 * syntax, then drop boilerplate sentences, symbol/number-heavy lines, nav-style Title Case runs, tiny fragments and
 * repeats. Line breaks are kept between surviving lines.
 */
export function cleanSourceText(text: string): string {
  text = stripEmoji(text);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawLine of text.split(/\n+/)) {
    if (/^\s*(#[\p{L}\p{N}_-]+[\s,]*)+$/u.test(rawLine)) continue; // hashtag-only lines ("#vaccines #health")
    const line = rawLine
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, " ")
      .replace(/^[\s#>*+\-|]+/, "").replace(/[*`]/g, "").replace(/\|/g, " ").replace(/\s+/g, " ").trim();
    if (!line) continue;
    const kept = sentences(line).filter((s) => {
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
export function gateCard<T extends CardText>(c: T, title = ""): T | null {
  const seenSentences = new Set<string>();
  const summary = sentences(stripEmoji(c.summary))
    .filter((x) => {
      const k = x.trim().toLowerCase();
      if (!k || isChromeSentence(x) || seenSentences.has(k)) return false;
      seenSentences.add(k);
      return true;
    }).join(" ").trim();
  const about = c.about && !isBoilerplate(c.about) ? stripEmoji(c.about) || null : null;
  // Key points must stand on their own: >= 30 chars, not cut off mid-thought, not a restatement of the title, the
  // about line or another point (> 0.85 token Jaccard).
  const keyPoints: string[] = [];
  for (const p of c.keyPoints.map(stripEmoji)) {
    if (!p || isChromeSentence(p) || p.length < 30 || DANGLING.test(p)) continue;
    if ([title, about ?? "", ...keyPoints].some((o) => o && jaccard(p, o) > 0.85)) continue;
    keyPoints.push(p);
  }
  const learn = c.learn && !isBoilerplate(c.learn) ? stripEmoji(c.learn) || null : null;
  const flow = !c.flow || c.flow.some(isBoilerplate) ? null : c.flow.map(stripEmoji);
  if (!summary && !keyPoints.length && !about) return null;
  return { ...c, summary, keyPoints, about, learn, flow };
}

/** Cut-off endings: "…", "...", or a trailing function word ("leads to", "and the"). */
const DANGLING = /(…|\.\.\.|\b(to|and|or|the|of|a|an|for|with|in|on|by|as|at|from|that|which|is|are)\s*[.,;:]?)\s*$/i;

// Low-quality sources never become cards (Q&A farms, app stores, social networks).
// Q&A farms / Pinterest on any subdomain; social networks only on their main/mobile hosts (blog.twitter.com is real
// engineering writing); app store listings.
const BLOCKED_DOMAINS = /(^|\.)(brainly\.[a-z.]+|quora\.com|pinterest\.[a-z.]+)$|^((m|mobile)\.)?(x\.com|twitter\.com|facebook\.com|instagram\.com|tiktok\.com|linkedin\.com|threads\.net)$|^(apps\.apple\.com|play\.google\.com)$/i;
export function isBlockedUrl(url: string): boolean {
  try {
    return BLOCKED_DOMAINS.test(new URL(url).hostname.replace(/^www\./, ""));
  } catch {
    return true;
  }
}

const SITE_SUFFIX_STOP = /^(how|what|why|when|where|who|the|a|an|of|and|to|for|in|on|with|is|are|your|you|guide|explained|introduction|basics|work|works)$/;
/**
 * Clean a stored title: emoji, site suffixes (" | CDC", " - Brainly.in", " — WHO", " - GeeksforGeeks"), trailing "..."
 * and stray separators. A " - subtitle" that reads like words (has common words, not Title Case) is kept; a pipe suffix
 * is always the site; a Title Case name only when >= 3 words remain. Returns "" for fragments without any letter
 * ("· 2.") — callers drop those items.
 */
export function cleanTitle(raw: string): string {
  let s = stripEmoji(raw).replace(/\s+/g, " ").trim().replace(/\s*(\.{3}|…)+$/, "");
  for (;;) {
    const m = s.match(/^(.{8,})\s+([|–—-])\s+((?:(?!\s[|–—-]\s).){2,40})$/);
    if (!m) break;
    const [, head, sep, tail] = m;
    const words = tail.split(" ");
    const sure = sep === "|" || /\.[a-z]{2,}$/i.test(tail) || words.every((w) => /^[\p{Lu}\d&.]+$/u.test(w)); // pipe / domain / ACRONYM
    // "Mayo Clinic", "GeeksforGeeks": 1-2 capitalised words, no common words; only one such suffix is stripped.
    const named = words.length <= 2 && head.trim().split(/\s+/).length >= 3 && words.every((w) => /^[\p{Lu}\d]/u.test(w)) && !words.some((w) => SITE_SUFFIX_STOP.test(w.toLowerCase()));
    if (!sure && !named) break;
    s = head.trim().replace(/\s*(\.{3}|…)+$/, ""); // a suffix may hide a trailing "..." ("Pod Communication, DNS ... - Site")
  }
  s = s.replace(/^[\s·•|:;,.\-–—]+|[\s·•|:;,\-–—]+$/g, "").trim();
  return /\p{L}/u.test(s) ? s : ""; // "C", "vi", "C++" are real titles; "· 2." is not
}

// Publisher names learners recognise; anything else shows as its bare domain ("roast28.com").
const PUBLISHERS: Record<string, string> = {
  "cdc.gov": "CDC", "who.int": "WHO", "nih.gov": "NIH", "nhs.uk": "NHS", "mayoclinic.org": "Mayo Clinic", "britannica.com": "Britannica",
  "khanacademy.org": "Khan Academy", "nature.com": "Nature", "sciencedirect.com": "ScienceDirect", "wikipedia.org": "Wikipedia",
  "arxiv.org": "arXiv", "github.com": "GitHub", "youtube.com": "YouTube", "youtu.be": "YouTube", "news.ycombinator.com": "Hacker News",
  "medium.com": "Medium", "nasa.gov": "NASA", "bbc.co.uk": "BBC", "bbc.com": "BBC", "nytimes.com": "The New York Times",
  "harvard.edu": "Harvard", "mit.edu": "MIT", "stanford.edu": "Stanford", "geeksforgeeks.org": "GeeksforGeeks", "ibm.com": "IBM",
};
/** Human publisher label for a source: known publisher, else the bare domain. Never an internal connector name. */
export function publisherLabel(url: string, source = ""): string {
  if (source === "youtube:3b1b") return "3Blue1Brown";
  if (source === "wikipedia") return "Wikipedia";
  if (source === "arxiv") return "arXiv";
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "the web";
  }
  const known = Object.keys(PUBLISHERS).find((d) => host === d || host.endsWith(`.${d}`));
  return known ? PUBLISHERS[known] : host;
}

// Connector fetch labels → what learners call them.
const SOURCE_NOUNS: Record<string, [string, string]> = {
  wikipedia: ["Wikipedia article", "Wikipedia articles"], arxiv: ["research paper", "research papers"],
  hn: ["discussion", "discussions"], searxng: ["web page", "web pages"], youtube: ["video", "videos"],
};
/** progress.fetched ({"wikipedia": 60, "hn:fresh": 3, ...}) → ["60 Wikipedia articles", "3 discussions"]; zero counts dropped. */
export function humanSources(fetched: Record<string, number>): string[] {
  const totals = new Map<string, number>();
  for (const [label, n] of Object.entries(fetched)) {
    const key = label.split(":")[0];
    if (SOURCE_NOUNS[key] && n > 0) totals.set(key, (totals.get(key) ?? 0) + n);
  }
  return [...totals].sort((a, b) => b[1] - a[1]).map(([key, n]) => `${n} ${SOURCE_NOUNS[key][n === 1 ? 0 : 1]}`);
}

/** A quiz must not say "according to this guide" without naming it: point at the card it came from. */
export function nameTheSource<T extends { question: string; explanation?: string }>(quiz: T | null, title: string): T | null {
  if (!quiz) return null;
  const fix = (s: string) => s.replace(/\b(according to|in|from|based on) (this|the) (guide|article|text|passage|source|page|video|post|reading)\b/gi, `$1 "${title}"`);
  return { ...quiz, question: fix(quiz.question), ...(quiz.explanation !== undefined ? { explanation: fix(quiz.explanation) } : {}) };
}

/** Token-set Jaccard similarity of two strings (non-stopword terms), 0..1. */
export function jaccard(a: string, b: string): number {
  const x = terms(a);
  const y = terms(b);
  if (!x.size && !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}
