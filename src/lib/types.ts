// Shared contracts. Every module codes against these; change them here only.

export type ContentType = "paper" | "video" | "article" | "news" | "resource" | "practice" | "lesson";   // practice: hands-on exercises (freeCodeCamp); lesson: a topic's own card, written by research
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
  summary?: string;            // what to store as the card summary when it differs from text (curated: the description only)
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
  topics: { name: string; phrases: string[]; objectives?: string[] }[];
}

/** goals.topics element. `embedding` is server-only: strip with publicTopics() before sending to a client. */
export interface StoredTopic {
  name: string;
  order: number;
  phrases: string[];
  objectives?: string[];       // 2-3 measurable learning objectives ("Explain …", "Compute …"), prerequisite order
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
  curatedEnriched: number;
  animations: number;            // Scenes generated this run (Manim jobs counted in manimQueued)
  manimQueued: number;
  junkDropped: number;
  deepdivesQueued: number;       // "Go deeper" articles pre-generated for this goal (feed order, DEEPDIVE_PREGEN)
  lessons: number;               // lessons written this run
  upgraded: number;              // link-only library items upgraded to full text
  llmCalls: number;
  budgetExhausted: boolean;
  questions?: number;            // interview-prep goals: private interview questions written this run
  roleDropped?: number;          // job goals: items not linked because they are off the role (feed.ts roleRelevant)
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
  items?: number;                // goal items linked so far (refresh the goal page when it changes)
  topics?: number;               // topics planned so far
  sourcesHuman?: string[];       // e.g. ["60 Wikipedia articles", "12 web pages", "3 discussions"]
  queuePosition?: number;        // GET /api/runs/[id] only: 0 = running, 1 = next, ...
  queuedBehind?: string;         // title of the goal whose research runs ahead of this one
  etaSeconds?: number;           // from the median of recent run durations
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
  role: CardRole | null;       // teaching role (null for items stored before roles existed)
  liked?: boolean;             // feed only: latest like/unlike state for this goal
  saved?: boolean;             // feed only: latest save/unsave state for this goal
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
  skillGroups?: { functional: string[]; technical: string[] };   // tailored copies: skills grouped for the print view
  certifications?: string[];   // "AWS Certified Machine Learning – Specialty (2024)", verbatim
}

export type FeedCard =
  | { kind: "item"; item: FeedCandidate; score: number }
  | { kind: "quiz"; quizId: string; itemId: string; question: string; choices: string[] }
  | { kind: "animation"; animation: Animation }
  | { kind: "question"; question: InterviewQuestion }   // interview-prep goals: after its topic's concept/visual cards
  | { kind: "session_end"; viewed: number; quizzed: number };

// ---------------------------------------------------------------------------------------------------------------
// Animated explainer scenes (declarative). Generated at research time; rendered by the client (no code execution).
// Coordinates are on a 0..100 x 0..100 canvas. Validation (backend zod): <= 20 elements, <= 8 steps, unique ids,
// arrow endpoints must reference existing element ids, every id in steps must exist.
export type SceneElement =
  | { id: string; type: "text"; text: string; x: number; y: number; size?: "sm" | "md" | "lg" }
  | { id: string; type: "box"; label: string; x: number; y: number; w?: number; h?: number }
  | { id: string; type: "circle"; label?: string; x: number; y: number; r?: number }
  | { id: string; type: "arrow"; from: string; to: string; label?: string }
  | { id: string; type: "math"; tex: string; x: number; y: number }
  | { id: string; type: "bar"; label: string; value: number; x: number; y: number };

export interface SceneStep {
  caption: string;          // narration shown while this step plays (<= 160 chars)
  show: string[];           // element ids that appear in this step
  hide?: string[];
  highlight?: string[];
}

export interface Scene { title: string; elements: SceneElement[]; steps: SceneStep[] }

/** A per-topic animated explainer. videoUrl is set only when the optional Manim sidecar rendered an MP4. */
export interface Animation { id: string; topic: string; title: string; scene: Scene; videoUrl: string | null }

/** Teaching role of a feed item, used to order a session like a lesson (hook -> visual -> example -> check). */
export type CardRole = "concept" | "visual" | "example" | "deep" | "news";

/** "Go deeper" article (Medium-style), generated once per item by the worker and shared. */
export interface DeepDive {
  title: string;
  subtitle: string;
  readMinutes: number;
  markdown: string;                                   // cites sources as [1], [2] ...
  mermaid: string | null;                             // flowchart TD/LR only, sanitized server-side
  scene: Scene | null;
  videos: { youtubeId: string; title: string }[];
  sources: { n: number; title: string; url: string; source: string }[];
  /** Presentation-style walkthrough for the article's Watch section (5-8 slides), always present when ready. */
  slides: Slide[];
  /** Ordered steps of the main process (3-6), drawn as the slideshow's flow diagram; null when not a process. */
  flow: string[] | null;
  /** MP4 from the optional Manim sidecar; null until rendered (the slideshow plays meanwhile). */
  videoUrl: string | null;
}

/** GET /api/items/[id]/deepdive `video`: where the article's Manim video stands (null until the article is ready). */
export interface VideoStatus {
  status: "none" | "queued" | "writing" | "rendering" | "ready" | "failed";   // writing = the LLM writes/fixes the Manim code
  startedAt: string | null;            // ISO: first picked up by a worker
  queuedAt: string | null;             // ISO
  etaSeconds: number | null;           // seconds left, from the median of the last 20 write+render durations; null if unknown
  attempt: number;                     // error-feedback rewrites so far (0-2)
  message: string;                     // friendly one-liner for the UI
}

/** One slide of the Watch slideshow. `focus` highlights DeepDive.flow[focus] or SceneStep[focus] when visual != "none". */
export interface Slide {
  title: string;                       // <= 60 chars
  points: string[];                    // 1-3 short bullets, <= 110 chars each
  visual: "none" | "flow" | "scene";
  focus?: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Careers: interview prep, resume tailoring, job tracker.

export type QuestionCategory = "technical" | "system_design" | "behavioral" | "resume" | "role";

/** A likely interview question. Built from the job description and/or the user's resume; PRIVATE to that user. */
export interface InterviewQuestion {
  id: string;
  category: QuestionCategory;
  topic: string;
  question: string;
  lookingFor: string[];        // what the interviewer wants to hear (2-4)
  answerOutline: string[];     // 3-6 bullets; for behavioral/resume questions grounded in the user's own resume (STAR)
  followUps: string[];         // 0-3 likely follow-up questions
  difficulty: Level;
  sources: { title: string; url: string }[];  // curated banks / articles it draws on (may be empty)
}

/** Resume tailoring result for one job. Never invents experience: only rewords/reorders what the resume already says. */
export interface TailorResult {
  scoreBefore: number;                                  // 0-100 keyword match
  scoreAfter: number;                                   // if every suggestion is accepted
  missingKeywords: string[];                            // in the job, absent from the resume
  summary: { before: string; after: string } | null;  // after: exactly 3 lines ('\n'), each grounded in a resume fact
  bullets: { section: "experience" | "projects"; entry: number; index: number; before: string; after: string; reason: string; keywordsAdded: string[] }[];
  skillsToAdd: string[];                                // evidenced in the resume text but missing from the skills list
  gaps: string[];                                       // required by the job and NOT evidenced: suggest learning, never add
  // v2 (absent on results made before it):
  keywords?: { term: string; priority: number; inResume: boolean }[];   // top 15 job keywords, priority 1 = most important
  skillsSection?: { functional: string[]; technical: string[] } | null; // only skills the resume evidences, job priority order
}

export type ApplicationStatus = "saved" | "applied" | "interviewing" | "offer" | "rejected";

export interface JobApplication {
  id: string;
  company: string;
  role: string;
  url: string | null;
  status: ApplicationStatus;
  notes: string;
  goalId: string | null;            // its interview-prep goal
  resumeVersionId: string | null;   // tailored resume copy used
  updatedAt: string;
  appliedAt?: string | null;        // set by mark-applied (the user applied themselves)
  listingId?: string | null;        // the job listing it was saved from
  interviewAt: string | null;
  followUpAt: string | null;        // appliedAt + 7 days when status becomes applied; cleared when status moves on
}

export type ApplicationEventKind = "created" | "status" | "note" | "interview_scheduled" | "prepared";
export interface ApplicationEvent {
  id: string;
  kind: ApplicationEventKind;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus | null;
  note: string | null;              // note: first 500 chars of the new notes; interview_scheduled: the ISO time
  at: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Timed tests. answerIndex / explanation / outline (and the graded fields) are only sent after submit.

export type TestKind = "topic" | "interview" | "mixed" | "aptitude";
export type SelfRating = "got_it" | "partly" | "missed";

export interface TestQuestion {
  id: string;                       // quiz_questions.id or interview_questions.id
  type: "mcq" | "open";
  prompt: string;
  choices?: string[];
  topic: string;
  source: "quiz" | "interview" | "generated" | "aptitude";
  answerIndex?: number;
  explanation?: string;
  outline?: string[];               // open: revealed after submit
  // after submit:
  choiceIndex?: number | null;      // mcq: what the user picked (null = unanswered)
  selfRating?: SelfRating | null;   // open: the user's own rating (null = unanswered)
  credit?: number;                  // 0 | 0.5 | 1
}

export interface TestAttempt {
  id: string;
  goalId: string;
  kind: TestKind;
  title: string;
  questions: TestQuestion[];
  durationSec: number;
  startedAt: string;
  submittedAt: string | null;
  score: number | null;             // 0-100
  perTopic: { topic: string; correct: number; total: number }[];
  overtime: boolean;                // submitted after startedAt + durationSec
}

export type TestAttemptSummary = Omit<TestAttempt, "questions"> & { questionCount: number };

export interface Dashboard {
  learning: { goalId: string; title: string; mastery: number; dueReviews: number; nextTopic: string | null; ready: boolean }[];
  interview: { goalId: string; title: string; questions: number; confident: number; practiceAgain: number }[];
  applications: {
    byStatus: Record<ApplicationStatus, number>;
    followUpsDue: { applicationId: string; company: string; role: string; appliedAt: string | null }[];
    upcomingInterviews: { applicationId: string; company: string; role: string; at: string }[];
  };
  jobs: { searches: number; newMatches: number; topMatches: { listingId: string; title: string; company: string; score: number }[] };
  resume: { hasResume: boolean; bullets: { strong: number; good: number; weak: number } };
  tests: { latest: { id: string; goalId: string; title: string; score: number | null; submittedAt: string }[] };
  stories: { count: number; gaps: Competency[] };   // competencies with no story yet
  mocks: { count: number; lastTotal: number | null; trend: number[]; change: number | null };   // trend: last 5 finished totals, oldest first; change = last - first of trend
}

/** A job from one source (global cache). Remote OK / Remotive require showing `source` and linking `url`. */
export interface JobListing {
  id: string;
  source: string;
  title: string;
  company: string;
  location: string | null;
  remote: boolean | null;
  salary: string | null;
  url: string;
  description: string;   // cleaned text, <= 8000 chars
  postedAt: string | null;
}

export interface JobSearch {
  id: string;
  query: string;
  location: string | null;
  remote: boolean;
  sources: string[];
  companies: { ats: "greenhouse" | "lever" | "ashby"; slug: string }[];
  daily: boolean;
  lastRunAt: string | null;
  newCount: number;
}

export type JobMatchStatus = "new" | "saved" | "dismissed" | "applied";

export interface JobMatch {
  listing: JobListing;
  score: number;          // 0-100, deterministic (keywords + embedding similarity, no LLM)
  reasons: string[];
  missing: string[];
  status: JobMatchStatus;
  applicationId: string | null;
  facets: JobFacets;
}

/** Facts parsed from a listing on read (src/lib/jobsearch/facets.ts); null = the listing doesn't say. */
export interface JobFacets {
  salary: { min: number; max: number; currency: string } | null; // annual, in that currency
  workMode: "remote" | "hybrid" | "onsite" | null;
  seniority: "entry" | "mid" | "senior" | "lead" | null;
  yearsAsked: number | null;
  jobType: "full_time" | "part_time" | "contract" | "internship" | null;
}
export type WorkMode = NonNullable<JobFacets["workMode"]>;
export type Seniority = NonNullable<JobFacets["seniority"]>;
export type YearsBucket = "0-2" | "3-5" | "6+";
/** Facets whose missing values can be kept with ?unknown=. */
export type UnknownFacet = "salary" | "workMode" | "seniority" | "years";

/** GET /api/job-searches/[id]/results */
export interface ResultsResponse {
  matches: JobMatch[];
  running: boolean;
  undated: number;
  total: number;  // status + posted filters only
  shown: number;  // after every filter, before the 300 cap
  hidden: Record<UnknownFacet | "otherCurrency", number>;
  facets: {
    workMode: Record<WorkMode | "unknown", number>;
    seniority: Record<Seniority | "unknown", number>;
    years: Record<YearsBucket | "unknown", number>;
    currency: Record<string, number>;
    salaryRange: Record<string, [number, number]>;
  };
  currency: string;
}

export interface JobSourceInfo {
  id: string;
  label: string;
  kind: "api" | "ats" | "scraper";
  enabled: boolean;
  needsKey: boolean;
  ownerOnly: boolean;
  note: string;
}

/** Apply prep for one application. The user submits it themselves; nothing is ever sent to the employer. */
export interface ApplyPrepResult {
  fitScore: number;   // = searchMatch.score (kept for older clients); UI label "Recruiter search match"
  searchMatch?: { score: number; matched: string[]; missing: string[] };
  reasons: string[];
  resumeVersionId: string | null;
  coverLetter: string;
  answers: { question: string; answer: string }[];
  applyUrl: string;
}

// --- B2: stories, mock interviews, company brief ---

export const COMPETENCIES = ["ownership", "leadership", "conflict", "failure", "impact", "ambiguity", "customer", "collaboration", "learning", "influence"] as const;
export type Competency = (typeof COMPETENCIES)[number];

/** A STAR story in the user's bank. PRIVATE. */
export interface Story {
  id: string;
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  metrics: string[];
  competencies: Competency[];
  source: "user" | "resume_draft";
  draft?: boolean;             // unfinished: may still hold fill-in prompts; saved stories never do
  updatedAt: string;
}
export type StoryDraft = Omit<Story, "id" | "updatedAt">;

export interface Rubric {
  structure: number;      // 0-5
  specifics: number;
  metrics: number;
  relevance: number;
  communication: number;
  total: number;          // 0-100
  strengths: string[];
  improve: string[];
  betterAnswer: string;   // grounded in the user's resume/stories; "" on the overall rubric
  dimensions?: string[];  // names of the five scores above, in order (they depend on the round type)
  offTopic?: boolean;     // relevance 1-2: total capped at 40
}

export type MockRoundType = "behavioral" | "technical" | "system_design" | "hr" | "product" | "sales" | "case";

export interface MockTurn {
  question: string;
  answer: string | null;
  score: Rubric | null;
  followUp: string | null;
  followUpAnswer: string | null;
  followUpScore: Rubric | null;
  scoring: boolean;
  error?: string;               // last scoring attempt failed (answer again to retry)
  questionId?: string | null;   // interview_questions.id it came from (feeds topic mastery)
}

export interface MockSession {
  id: string;
  goalId: string | null;
  applicationId: string | null;
  roundType: MockRoundType;
  status: "active" | "done";
  turns: MockTurn[];
  overall: Rubric | null;
  dimensions: string[];   // the round's five rubric dimension names (structure..communication slots, in order)
  createdAt: string;
}

export interface CompanyBrief {
  company: {
    summary: string;              // falls back to `notice` when no source supports a summary
    notice?: string | null;       // set when public sources are thin: say so instead of padding
    products: string[];
    values: string[];
    recentNews: { title: string; url: string; date: string | null }[];
    interviewNotes: string[];
    sources: { title: string; url: string }[];
    missing?: string[];           // parts no public source covered ("products", "interview process"…): ask the recruiter
  };
  tellMeAboutYourself: string;   // 60-90 s spoken, from resume + profile
  whyUs: string;
  whyUsBasis?: "sources" | "job_description" | "none";   // thin company sources: why-us comes from the job description
  questionsToAsk: string[];
}

// --- B1: career profile, blueprints, resume checks ---

export type RoleFamily = "software" | "data" | "product" | "design" | "sales" | "marketing" | "operations" | "other";
export type CareerLevel = "fresher" | "mid" | "senior" | "staff" | "manager";
export type Region = "india" | "global";

/** career_profiles.data: what the user is aiming for. Every hiring feature reads it. */
export interface CareerProfile {
  roleFamily: RoleFamily;
  roleTitle: string;
  level: CareerLevel;
  region: Region;
  yearsExperience: number | null;
  targetCompanies: string[];
  targetDate?: string | null;         // YYYY-MM-DD: when the user wants to be interview-ready (roadmap)
  weeklyHours?: number | null;        // hours a week the user can put in (roadmap)
}

export interface BlueprintRound {
  id: string;
  name: string;
  what: string;                       // what happens in the round
  scoredOn: string[];                 // what interviewers score
  prepTopics: string[];
  questionTypes: QuestionCategory[];
  weight: number;                     // 1-3: how much the round decides the outcome
}

/** Curated rounds to expect for a role family x level x region (static, no LLM). Rounds are in interview order. */
export interface InterviewBlueprint {
  roleFamily: RoleFamily;
  level: CareerLevel;
  region: Region;
  rounds: BlueprintRound[];
  notes: string[];
  variant?: "ml_engineer" | "data_scientist";   // title-based ML variant of a data/software/other family
}

/** GET /api/resume/checks: deterministic resume checks (no LLM, no fake ATS score). */
export interface ResumeChecks {
  parseSafety: { ok: boolean; issues: string[] };
  skim: { topThird: string; issues: string[] };          // what a recruiter sees in ~7 s
  length: { estimatedPages: number; recommended: "1" | "1-2" | "2"; ok: boolean };
  regional: { issues: string[] };
  knockouts: { issue: string; severity: "high" | "medium" | "low" }[];
  searchMatch: { score: number; matched: string[]; missing: string[] } | null;   // UI label: "Recruiter search match"
  empty?: true;        // no resume (or nothing in it) yet: every check is empty and `message` says what to do
  message?: string;
}

// --- P1: platform profiles ---

/** A platform registry id (src/lib/platforms.ts). */
export type Platform = import("@/lib/platforms").PlatformId;

/** platform_profiles.data: the user's own profile on a job platform (typed, imported from LinkedIn's PDF, or pasted). PRIVATE. */
export interface PlatformProfile {
  platform: Platform;
  headline: string;              // LinkedIn headline / Naukri resume headline / Indeed job title
  about: string;                 // LinkedIn About / Naukri profile summary / Indeed summary
  experience: { title: string; company: string; dates: string; description: string }[];
  skills: string[];              // display order
  location: string;
  openToWork: boolean | null;    // LinkedIn Open to Work / Indeed Ready to work; null = not set
  extras: Record<string, string>; // the registry entry's non-core fields (e.g. noticePeriod, customUrl, searchable, pinned)
  updatedAt: string;             // ISO
}

/** GET /api/platform-profiles/[platform]/checks: deterministic (no LLM). `why` cites a rule id from docs/PLATFORM-PROFILES.md. */
export interface PlatformChecks {
  score: number;                 // 0-100: pass 1, warn 0.5, fail 0, averaged
  items: { id: string; label: string; status: "pass" | "warn" | "fail"; why: string; fix: string }[];
  searchKeywords: { term: string; inProfile: boolean; where: string[] }[];
  consistency: { field: string; resume: string; profile: string; issue: string }[];
}

/** Worker result: grounded rewrite suggestions; never adds a skill, number or name the resume/profile doesn't have. */
export interface PlatformRewrite {
  headlines: string[];           // 3 variants within the platform's headline limits
  about: string;                 // "" when the platform has no about field
  experience: { index: number; before: string; after: string }[];
  skills: { add: string[]; reorder: string[] };
}

// ---- Board (saved cards, free notes) and reported cards ----
export type BoardStatus = "todo" | "doing" | "done";
export interface BoardEntry {
  id: string; itemId: string | null; title: string; url: string | null; summary: string | null; source: string | null;
  goalId: string | null; goalTitle: string | null; saved: boolean; removed: boolean; status: BoardStatus; note: string; commentCount: number; updatedAt: string;
}
export interface BoardLiked { itemId: string; title: string; url: string; summary: string | null; goalId: string | null; saved: boolean }
export interface BoardComment { id: string; body: string; createdAt: string }
export type ReportReason = "wrong" | "broken_link" | "off_topic" | "thin" | "other";
export interface ReportedItem {
  itemId: string; title: string; url: string; reports: number; reasons: Partial<Record<ReportReason, number>>; notes: string[];
  goals: { id: string; title: string }[]; firstReportedAt: string;
}
export interface HiddenItem { itemId: string; title: string; url: string; hiddenAt: string }
