// Shared contracts. Every module codes against these; change them here only.

export type ContentType = "paper" | "video" | "article" | "news" | "resource";
export type Level = "beginner" | "intermediate" | "advanced";

/** What a connector returns before any LLM/embedding work. */
export interface RawItem {
  type: ContentType;
  url: string;                 // any form; canonicalized later
  externalId?: string;         // arXiv id ("2401.01234"), YouTube video id
  title: string;
  text: string;                // short text for summarizing: abstract / description / heading path. <= ~1500 chars
  source: string;              // "arxiv" | "youtube" | "hn" | "searxng" | `github:${owner}/${repo}`
  publishedAt?: string;        // ISO
  curated?: boolean;
  license?: string;
  attribution?: string;
  topicHint?: string;          // e.g. heading path for curated lists
}

export type ConnectorName = "arxiv" | "youtube" | "hn" | "searxng" | "wikipedia";

/** One fetch: a topic's search phrase sent to one connector (built in code, never by the LLM). */
export interface PlannedQuery {
  q: string;
  source: ConnectorName;
  topic: string;
}

/** Plan / reflect LLM output: curriculum-ordered topics, each with 1–2 short search phrases. */
export interface ResearchPlan {
  topics: { name: string; phrases: string[] }[];
}

/** goals.topics element. `embedding` is server-only: strip with publicTopics() before sending to a client. */
export interface StoredTopic {
  name: string;
  order: number;
  phrases: string[];
  embedding?: number[];
}

/** research_runs.trace */
export interface ResearchTrace {
  rounds: number;
  coverageBefore: Record<string, number>;
  coverageAfter: Record<string, number>;
  fetched: Record<string, number>;   // per connector; extra searches as "hn:fresh", "arxiv:fresh", "youtube:explainer"
  academic: boolean;             // PLAN: research papers useful for this goal (false ⇒ no arXiv)
  skipped: string[];             // connectors deliberately not queried (e.g. "arxiv" for non-academic goals)
  reflected: string[];           // topics a REFLECT call produced new phrases for
  enriched: number;              // items summarized by the LLM
  fallback: number;              // items stored with an extractive summary
  curatedEnriched: number;       // linked curated items given about/learn by the LLM
  llmCalls: number;
  budgetExhausted: boolean;
}

/** research_runs.progress — live status for the UI; written at stage changes and at most 1/s in between. */
export interface ResearchProgress {
  stage: "queued" | "planning" | "library" | "fetching" | "reading" | "summarizing" | "reflecting" | "saving" | "done" | "failed";
  message: string;
  done?: number;
  total?: number;
  fetched: Record<string, number>;
  llmCalls: number;
  llmBudget: number;
  round: number;
  updatedAt: string;             // ISO
}

/** One item's LLM enrichment (batch call output element). */
export interface Enrichment {
  index: number;               // index into the batch input
  summary: string;             // <= 60 words, grounded in the given text only
  topic: string;               // one of plan topics (or closest)
  difficulty: Level;
  quality: number;             // 0..1 relevance+usefulness for the goal
  quiz: { question: string; choices: string[]; answerIndex: number; explanation: string } | null;
}

export interface LlmUsage { calls: number; inputTokens: number; outputTokens: number }

/** A row the feed ranker scores (built by SQL, ranked in JS). */
export interface FeedCandidate {
  id: string;
  type: ContentType;
  title: string;
  summary: string;
  url: string;
  externalId: string | null;
  source: string;
  topic: string | null;
  difficulty: string | null;
  quality: number;
  curated: boolean;
  relevance: number;           // goal_items.relevance (cosine sim 0..1)
  publishedAt: string | null;
  license?: string | null;    // curated items: SPDX id; null = no license (titles/links only)
  about: string | null;        // one line: what this card is about
  learn: string | null;        // one line starting with a verb: what you'll be able to do/know after it
  keyPoints: string[];         // 2-4 short grounded facts/ideas (<= 160 chars each); [] when none
  flow: string[] | null;       // 3-6 ordered short steps (<= 90 chars) for a process/how-to/mechanism, else null
}

/** resumes.data — single-user resume, edited in the UI (no LLM). */
export interface Resume {
  name: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  links: { label: string; url: string }[];
  summary: string;
  experience: { company: string; title: string; location: string; start: string; end: string; bullets: string[] }[];
  education: { school: string; degree: string; start: string; end: string; details: string }[];
  skills: string[];
  projects: { name: string; url: string; bullets: string[] }[];
}

export type FeedCard =
  | { kind: "item"; item: FeedCandidate; score: number }
  | { kind: "quiz"; quizId: string; itemId: string; question: string; choices: string[] }
  | { kind: "session_end"; viewed: number; quizzed: number };
