import "./env-clean";
import { z } from "zod";

const opt = z.string().optional().transform((v) => v?.trim() || undefined);
const Env = z.object({
  DATABASE_URL: z.string().default("postgres://primer:primer@localhost:5433/primer"),
  LLM_PROVIDER: z.enum(["ollama", "anthropic", "google", "openai-compatible", "claude-cli", "codex-cli", "mock"]).default("ollama"),
  CLI_MODEL: opt,                                         // claude-cli / codex-cli: --model value (empty = the CLI's default)
  CLI_TIMEOUT_SEC: z.coerce.number().int().default(300),
  LLM_MODEL: z.string().default("qwen3:4b"),
  OLLAMA_BASE_URL: z.string().default("http://localhost:11434/api"),
  ANTHROPIC_API_KEY: opt,
  ANTHROPIC_BASE_URL: opt,
  GOOGLE_GENERATIVE_AI_API_KEY: opt,
  OPENAI_COMPATIBLE_BASE_URL: opt,
  OPENAI_COMPATIBLE_API_KEY: opt,
  EMBED_MODE: z.enum(["local", "fake"]).default("local"),
  YOUTUBE_API_KEY: opt,
  SEARXNG_URL: opt,
  CRAWL4AI_URL: opt,
  CRAWL4AI_API_TOKEN: opt,
  GITHUB_TOKEN: opt,
  CHROME_PATH: opt,
  GOOGLE_CLIENT_ID: opt,                                    // both set = "Continue with Google" on sign-in/up
  GOOGLE_CLIENT_SECRET: opt,                                         // headless Chromium for profile links (set in the Docker image)
  CONTACT_EMAIL: opt,
  RESEARCH_DAILY_CAP: z.coerce.number().default(3),
  RESEARCH_COOLDOWN_MIN: z.coerce.number().default(30),
  MAX_LLM_CALLS: z.coerce.number().int().default(10),
  MAX_ANIMATIONS: z.coerce.number().int().default(3),   // Scenes per research run (1 LLM call each)
  ANIMATOR_URL: opt,                                    // Manim sidecar; unset = scenes only, no MP4s
  WORKER_ROLE: z.enum(["all", "render", "llm"]).default("all"), // render: only the 'render' queue; llm: everything else
  MEDIA_DIR: opt,                                       // default: /app/media if present, else ./.media
  DEEPDIVE_DAILY_CAP: z.coerce.number().int().default(20),   // on-demand "Go deeper" articles per 24h
  DEEPDIVE_PREGEN: z.coerce.number().int().default(3),       // articles pre-written per research run (feed order)
  MAX_ROUNDS: z.coerce.number().int().default(2),
  TARGET_PER_TOPIC: z.coerce.number().int().default(6),
  MIN_PER_TOPIC: z.coerce.number().int().default(3),
  PUBLIC_URL: opt,                                          // e.g. https://primer.example.com (named tunnel); empty = localhost + quick tunnels
  BETTER_AUTH_SECRET: opt,                                  // required in production
  INVITE_CODE: opt,                                         // set = signing up with it gives the owner's AI; without it, bring your own
  OWNER_EMAIL: opt,                                         // first signup with this email owns the instance + the old 'local' data
  IMPORT_DAILY_CAP: z.coerce.number().int().default(10),   // resume file imports per user per 24h (1 LLM call each)
  TAILOR_DAILY_CAP: z.coerce.number().int().default(10),   // resume tailoring jobs per user per 24h (1 LLM call each)
  MAX_GOALS_PER_USER: z.coerce.number().int().default(20),
  ADZUNA_APP_ID: opt,                                       // Adzuna job search API; both empty = source disabled
  ADZUNA_APP_KEY: opt,
  ENABLE_JOBSPY: z.string().optional().transform((v) => v?.trim().toLowerCase() === "true"), // owner-only scraper sidecar
  // The owner's engine only while the owner is at the computer the worker runs on (macOS idle time); else AI is paused.
  AI_WHEN_ACTIVE: z.string().optional().transform((v) => v?.trim().toLowerCase() === "true"),
  AI_IDLE_MINUTES: z.coerce.number().positive().default(15),
  JOBSPY_URL: opt,                                          // e.g. http://jobspy:8000 (worker only, docker profile 'jobs')
  JOB_SEARCH_DAILY_CAP: z.coerce.number().int().default(30), // job search runs per user per 24h (no LLM)
  QUESTION_GEN_DAILY_CAP: z.coerce.number().int().default(5), // MCQ top-ups per user per 24h (1 LLM call each)
  APPLY_PREP_DAILY_CAP: z.coerce.number().int().default(10), // apply preps per user per 24h (2 LLM calls each)
  PROFILE_REWRITE_DAILY_CAP: z.coerce.number().int().default(10), // platform profile rewrites per user per 24h (1 LLM call each)
  MOCK_DAILY_CAP: z.coerce.number().int().default(30),       // mock answers scored per user per 24h (1 LLM call each)
  BRIEF_DAILY_CAP: z.coerce.number().int().default(10),      // company briefs per user per 24h (1 LLM call each)
  STORY_DRAFT_DAILY_CAP: z.coerce.number().int().default(5), // story drafts from the resume per user per 24h (1 LLM call each)
  ENRICH_BATCH: opt.pipe(z.coerce.number<string | undefined>().int().positive().optional()), // default: 8 for ollama, else 20
});
export type Config = z.infer<typeof Env>;

// Lazy: each property read re-parses process.env, so tests can change env at any time.
export const config = new Proxy({} as Config, {
  get: (_, key) => Env.parse(process.env)[key as keyof Config],
});
