import { AsyncLocalStorage } from "node:async_hooks";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import os from "node:os";
import { z } from "zod";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { llmObject } from "@/lib/llm";
import { getBoss } from "@/lib/research/enqueue";

/**
 * The AI engine, chosen by the owner in the app (app_settings 'ai') or else by .env. Resolution: DB setting > .env, per
 * field (a DB setting without a model/base URL/key falls back to that provider's .env value). API keys are stored
 * AES-256-GCM encrypted with a key derived from BETTER_AUTH_SECRET and never leave the server (views say set/not set).
 * A key only goes to the endpoint it was entered for: changing provider or base URL drops a stored key, and the .env key
 * is used only with the .env base URL.
 */
export const PROVIDERS = ["ollama", "claude-cli", "codex-cli", "anthropic", "google", "openai-compatible"] as const;
export type Provider = (typeof PROVIDERS)[number];
const LABELS: Record<Provider, string> = {
  ollama: "Ollama (local)", "claude-cli": "Claude Code (subscription CLI)", "codex-cli": "Codex (subscription CLI)",
  anthropic: "Anthropic API", google: "Google Gemini API", "openai-compatible": "OpenAI-compatible API",
};
export const PRESETS = [
  { label: "xAI", baseUrl: "https://api.x.ai/v1" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
];
const USES_BASE_URL = new Set<string>(["ollama", "anthropic", "openai-compatible"]);
const KEYLESS = new Set<string>(["ollama", "claude-cli", "codex-cli"]);
const isCli = (p: string) => p === "claude-cli" || p === "codex-cli";

/** The resolved engine. apiKey is plaintext: server-side only, never logged or returned. */
export type Ai = { provider: Provider | "mock"; model: string; baseUrl?: string; apiKey?: string; source: "app" | "env" | "user" };
const Stored = z.object({ provider: z.enum(PROVIDERS), model: z.string().optional(), baseUrl: z.string().optional(), apiKey: z.string().optional() });
type Stored = z.infer<typeof Stored>;

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);
export const AiInput = z.object({
  provider: z.enum(PROVIDERS),
  model: z.string().trim().max(200).regex(/^(?!-)[\w.:/@+-]*$/).optional(), // also a CLI argument: never a flag
  baseUrl: z.union([z.literal(""), httpUrl]).optional(),
  apiKey: z.string().trim().min(1).max(1000).optional(),
}).strict();

// --- encryption at rest ---
const secretKey = () => {
  if (!config.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is not set");
  return Buffer.from(hkdfSync("sha256", config.BETTER_AUTH_SECRET, "primer", "ai-settings-v1", 32));
};
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", secretKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}
export function decrypt(blob: string): string {
  if (!blob.startsWith("v1:")) throw new Error("unknown key format");
  const b = Buffer.from(blob.slice(3), "base64");
  if (b.length < 28) throw new Error("key blob too short"); // 12-byte IV + 16-byte tag
  const d = createDecipheriv("aes-256-gcm", secretKey(), b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
const tryDecrypt = (blob: string) => {
  try { return decrypt(blob); } catch { console.warn("[ai] stored API key can't be decrypted (BETTER_AUTH_SECRET changed?); re-enter it"); return undefined; }
};

// --- base URL policy: a key only travels over https; never to link-local/metadata addresses ---
// ponytail: checks the literal host (URL() normalises decimal/hex IPv4 forms); a DNS name pointing at these isn't resolved
// here. Owner-only setting, so that ceiling is accepted; resolve + pin the address if non-owners can ever set URLs.
const BLOCKED_HOST = /^(?:169\.254\.\d+\.\d+|0\.0\.0\.0|\[::\]|\[::ffff:[^\]]*\]|\[fe[89ab][0-9a-f]?:[^\]]*\]|\[fd00:ec2:[^\]]*\]|metadata|metadata\.google\.internal)$/i;
const LOOPBACK = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;
/** Why a base URL can't be used for this provider, or null. Pure; also guards the Ollama probe. */
export function baseUrlProblem(provider: Provider, url: string): "base_url_unused" | "base_url_insecure" | "base_url_blocked" | null {
  if (!USES_BASE_URL.has(provider)) return "base_url_unused";
  let u: URL;
  try { u = new URL(url); } catch { return "base_url_blocked"; }
  if (!/^https?:$/.test(u.protocol) || BLOCKED_HOST.test(u.hostname)) return "base_url_blocked";
  if (u.protocol === "http:" && provider !== "ollama" && !(provider === "openai-compatible" && LOOPBACK.test(u.hostname))) return "base_url_insecure";
  return null;
}

// --- resolution ---
const envBaseUrl = (p: string) =>
  p === "ollama" ? config.OLLAMA_BASE_URL : p === "anthropic" ? config.ANTHROPIC_BASE_URL : p === "openai-compatible" ? config.OPENAI_COMPATIBLE_BASE_URL : undefined;
const envKey = (p: string) =>
  p === "anthropic" ? config.ANTHROPIC_API_KEY : p === "google" ? config.GOOGLE_GENERATIVE_AI_API_KEY : p === "openai-compatible" ? config.OPENAI_COMPATIBLE_API_KEY : undefined;
const envModel = (p: string) => (isCli(p) ? config.CLI_MODEL ?? "" : p === config.LLM_PROVIDER ? config.LLM_MODEL : "");

export function resolveAi(s: Stored | null): Ai {
  const provider = s?.provider ?? config.LLM_PROVIDER;
  const baseUrl = s?.baseUrl || envBaseUrl(provider);
  const apiKey = KEYLESS.has(provider) ? undefined : s?.apiKey ? tryDecrypt(s.apiKey) : baseUrl === envBaseUrl(provider) ? envKey(provider) : undefined;
  return { provider, model: s?.model || envModel(provider), baseUrl, apiKey, source: s ? "app" : "env" };
}

async function loadStored(): Promise<Stored | null> {
  try {
    const [r] = await q<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'ai'`);
    return r ? Stored.parse(r.value) : null;
  } catch (e) {
    console.warn("[ai] app settings unavailable, using .env:", e instanceof Error ? e.message : e);
    return null;
  }
}

// Workers re-read the owner's choice every TTL; the app process forgets it on save.
const TTL_MS = 10_000;
let cache: { at: number; row: Promise<Stored | null> } | undefined;
export const forgetAi = () => { cache = undefined; };
/**
 * The engine LLM calls use now. Inside aiUser.run(userId) (a worker job for that user): a verified user gets the owner's
 * engine, an unverified one their own (OwnAiRequired without one). Otherwise the owner's: DB setting > .env, re-read
 * from the DB at most every 10 s.
 */
export async function currentAi(): Promise<Ai> {
  const uid = aiUser.getStore();
  if (uid) {
    const a = await cachedAccess(uid);
    if (!a.verified) return ownEngine(a) ?? Promise.reject(new OwnAiRequired());
  }
  if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), row: loadStored() };
  return resolveAi(await cache.row);
}

/** Save the owner's choice. Returns an error code when the result couldn't make a call. */
export async function saveAi(input: z.infer<typeof AiInput>): Promise<"ok" | "model_required" | "base_url_required" | "secret_missing" | NonNullable<ReturnType<typeof baseUrlProblem>>> {
  const baseUrl = input.baseUrl || undefined;
  const bad = baseUrl && baseUrlProblem(input.provider, baseUrl);
  if (bad) return bad;
  const old = await loadStored();
  if (input.apiKey && !config.BETTER_AUTH_SECRET) return "secret_missing";
  const sameEndpoint = old && old.provider === input.provider && old.baseUrl === baseUrl;
  const apiKey = KEYLESS.has(input.provider) ? undefined : input.apiKey ? encrypt(input.apiKey) : sameEndpoint ? old.apiKey : undefined;
  const next: Stored = { provider: input.provider, model: input.model || undefined, baseUrl, apiKey };
  const ai = resolveAi(next);
  if (!isCli(ai.provider) && !ai.model) return "model_required";
  if (ai.provider === "openai-compatible" && !ai.baseUrl) return "base_url_required";
  await q(`INSERT INTO app_settings (key, value) VALUES ('ai', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(next)]);
  forgetAi();
  return "ok";
}

// --- open signup: per-user engines ---
/** The user a worker job runs for (set by the worker per job); currentAi() picks the engine for them. */
export const aiUser = new AsyncLocalStorage<string>();
export const OWN_AI_REQUIRED = "Connect your own AI in Settings > AI engine to use this. Accounts made with an invite code use the owner's.";
export class OwnAiRequired extends Error { constructor() { super(OWN_AI_REQUIRED); } }

// --- AI_WHEN_ACTIVE: the owner's engine (their subscription CLI) only while they are at the worker's computer ---
export const AI_PAUSED = "AI is paused right now: it only runs while the owner is at their computer. Everything else works; try the AI features again later.";
export class AiPaused extends Error { constructor() { super(AI_PAUSED); } }
/** Seconds since the last keyboard/mouse input, from macOS `ioreg` (HIDIdleTime, ns); null where it can't be read. */
export const parseIdle = (ioreg: string) => { const m = ioreg.match(/"HIDIdleTime" = (\d+)/); return m ? Number(m[1]) / 1e9 : null; };
/** Is the owner at this (worker's) computer? Unknown (not macOS, sleeping) counts as away. */
export async function ownerAtComputer(): Promise<boolean> {
  const r = await sh("/usr/sbin/ioreg", ["-c", "IOHIDSystem"]); // full path: the launchd agent's PATH has no /usr/sbin
  const idle = r.ok ? parseIdle(r.out) : null;
  return idle !== null && idle < config.AI_IDLE_MINUTES * 60;
}
/** Worker side, before every call on the owner's engine: no subscription calls while the owner is away (scheduled jobs too). */
export async function assertOwnerActive(ai: Ai): Promise<void> {
  if (config.AI_WHEN_ACTIVE && ai.source !== "user" && !(await ownerAtComputer())) throw new AiPaused();
}
/** App side: a worker heartbeat in the last 2 minutes says the owner is at its computer (the Mac's asleep or off: none). */
async function ownerAvailable(): Promise<boolean> {
  const [r] = await q(`SELECT 1 FROM worker_heartbeats WHERE role <> 'render' AND seen_at > now() - interval '2 minutes'
    AND (info->>'active')::boolean IS TRUE LIMIT 1`);
  return !!r;
}

/**
 * Hosted APIs an unverified user can bring. Fixed endpoints: a non-owner never makes the server send requests (or their
 * key) to an address they choose, and never runs the owner's local Ollama or logged-in CLIs.
 */
export const USER_ENDPOINTS = [
  { id: "anthropic", label: "Anthropic (Claude)", provider: "anthropic" },
  { id: "google", label: "Google Gemini", provider: "google" },
  { id: "openai", label: "OpenAI", provider: "openai-compatible", baseUrl: "https://api.openai.com/v1" },
  { id: "xai", label: "xAI (Grok)", provider: "openai-compatible", baseUrl: "https://api.x.ai/v1" },
  { id: "groq", label: "Groq", provider: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "openrouter", label: "OpenRouter", provider: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1" },
] as const satisfies readonly { id: string; label: string; provider: Provider; baseUrl?: string }[];
type EndpointId = (typeof USER_ENDPOINTS)[number]["id"];
const ENDPOINT_IDS = USER_ENDPOINTS.map((e) => e.id) as [EndpointId, ...EndpointId[]];
const UserStored = z.object({ endpoint: z.enum(ENDPOINT_IDS), model: z.string(), apiKey: z.string() });
export const UserAiInput = z.object({
  endpoint: z.enum(ENDPOINT_IDS),
  model: z.string().trim().min(1).max(200).regex(/^(?!-)[\w.:/@+-]*$/),
  apiKey: z.string().trim().min(1).max(1000).optional(),
}).strict();

type Access = { verified: boolean; own: z.infer<typeof UserStored> | null };
async function access(userId: string): Promise<Access> {
  const [r] = await q<{ verified: boolean; role: string; value: unknown }>(
    `SELECT u.verified, u.role, s.value FROM users u LEFT JOIN user_ai_settings s ON s.user_id = u.id WHERE u.id = $1`, [userId]);
  const own = UserStored.safeParse(r?.value);
  return { verified: !!r && (r.verified || r.role === "owner"), own: own.success ? own.data : null };
}
// Workers re-read a user's access every TTL, like the owner's setting; saves in the app process forget it at once.
const accessCache = new Map<string, { at: number; row: Promise<Access> }>();
const cachedAccess = (userId: string) => {
  let c = accessCache.get(userId);
  if (!c || Date.now() - c.at > TTL_MS) accessCache.set(userId, c = { at: Date.now(), row: access(userId) });
  return c.row;
};
export const forgetUserAi = (userId: string) => accessCache.delete(userId);
function ownEngine(a: Access): Ai | null {
  if (!a.own) return null;
  const e = USER_ENDPOINTS.find((x) => x.id === a.own!.endpoint)!;
  const apiKey = tryDecrypt(a.own.apiKey);
  return apiKey ? { provider: e.provider, model: a.own.model, baseUrl: "baseUrl" in e ? e.baseUrl : undefined, apiKey, source: "user" } : null;
}

/**
 * Why this user can't start AI work now, or null. Unverified: they need their own engine. Verified (the owner's engine):
 * with AI_WHEN_ACTIVE, the owner must be at the worker's computer.
 */
export const AI_BLOCKS = { own_ai_required: OWN_AI_REQUIRED, ai_paused: AI_PAUSED } as const;
export async function aiBlock(userId: string): Promise<keyof typeof AI_BLOCKS | null> {
  const a = await access(userId);
  if (!a.verified) return ownEngine(a) ? null : "own_ai_required";
  return config.AI_WHEN_ACTIVE && !(await ownerAvailable()) ? "ai_paused" : null;
}
export const canUseAi = async (userId: string) => !(await aiBlock(userId));
/** Throws OwnAiRequired (route(): 403) or AiPaused (503) when the user can't start AI work now. */
export async function assertAi(userId: string): Promise<void> {
  const b = await aiBlock(userId);
  if (b === "own_ai_required") throw new OwnAiRequired();
  if (b) throw new AiPaused();
}
/** The refusal research / deep-dive requests return (they answer with objects, not exceptions). */
export const aiRefusal = (b: keyof typeof AI_BLOCKS) => ({ error: AI_BLOCKS[b], code: b, status: b === "ai_paused" ? 503 as const : 403 as const });

/** Settings > AI engine for a non-owner: verified or not, their own engine (key as set), the endpoints they can pick. */
export async function userAiView(userId: string) {
  const a = await access(userId);
  return {
    verified: a.verified,
    own: a.own ? { endpoint: a.own.endpoint, model: a.own.model, apiKey: "set" as const } : null,
    endpoints: USER_ENDPOINTS.map(({ id, label }) => ({ id, label })),
  };
}
/** Save an unverified user's engine. Omitted apiKey keeps the stored one while the endpoint stays the same. */
export async function saveUserAi(userId: string, input: z.infer<typeof UserAiInput>): Promise<"ok" | "key_required" | "secret_missing"> {
  if (!config.BETTER_AUTH_SECRET) return "secret_missing";
  const [old] = await q<{ value: unknown }>(`SELECT value FROM user_ai_settings WHERE user_id = $1`, [userId]);
  const prev = UserStored.safeParse(old?.value);
  const apiKey = input.apiKey ? encrypt(input.apiKey) : prev.success && prev.data.endpoint === input.endpoint ? prev.data.apiKey : null;
  if (!apiKey) return "key_required";
  await q(`INSERT INTO user_ai_settings (user_id, value) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [userId, JSON.stringify({ endpoint: input.endpoint, model: input.model, apiKey })]);
  forgetUserAi(userId);
  return "ok";
}
export async function deleteUserAi(userId: string): Promise<void> {
  await q(`DELETE FROM user_ai_settings WHERE user_id = $1`, [userId]);
  forgetUserAi(userId);
}

/** Back to .env: forget the owner's choice (and its stored key). */
export async function resetAi(): Promise<void> {
  await q(`DELETE FROM app_settings WHERE key = 'ai'`);
  forgetAi();
}

/** What the client may see: never the key. */
export const aiView = (ai: Ai) => ({ provider: ai.provider, model: ai.model || null, baseUrl: ai.baseUrl ?? null, apiKey: ai.apiKey ? "set" : "not set", source: ai.source });

/** Strip secrets from a provider error before it is stored, logged or shown. */
export const redact = (msg: string, ...secrets: (string | undefined)[]) =>
  secrets.filter((s): s is string => !!s && s.length >= 6).reduce((m, s) => m.replaceAll(s, "[redacted]"), msg)
    .replace(/\b(?:sk|xai|gsk|AIza)[-_A-Za-z0-9]{12,}/g, "[redacted]").replace(/(Bearer|x-api-key:?|key=)\s*\S+/gi, "$1 [redacted]").slice(0, 500);

// --- worker heartbeat ---
type Caps = {
  provider: string; model: string | null;
  claude: { installed: boolean; version: string | null; loggedIn: boolean };
  codex: { installed: boolean; version: string | null; loggedIn: boolean };
  ollama: { reachable: boolean; models: string[] };
  active?: boolean | null;
};
const sh = (cmd: string, args: string[]) => new Promise<{ ok: boolean; out: string }>((resolve) =>
  execFile(cmd, args, { timeout: 15_000, maxBuffer: 1 << 20 }, (e, out) => resolve({ ok: !e, out: String(out) })));
const firstLine = (s: string) => s.trim().split("\n")[0].slice(0, 80) || null;

/** What this worker can run. Status commands are the CLIs' official ones; only booleans/versions are kept (no emails, no tokens). */
export async function capabilities(): Promise<Caps> {
  const ai = await currentAi();
  const ollamaUrl = (ai.provider === "ollama" ? ai.baseUrl : undefined) ?? config.OLLAMA_BASE_URL;
  const [cv, xv, cs, xs, tags] = await Promise.all([
    sh("claude", ["--version"]), sh("codex", ["--version"]), sh("claude", ["auth", "status", "--json"]), sh("codex", ["login", "status"]),
    baseUrlProblem("ollama", ollamaUrl) ? null
      : fetch(`${ollamaUrl.replace(/\/$/, "")}/tags`, { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  let claudeIn = false;
  try { claudeIn = cs.ok && (JSON.parse(cs.out) as { loggedIn?: unknown }).loggedIn === true; } catch {}
  const models = (tags as { models?: { name?: unknown }[] } | null)?.models;
  return {
    provider: ai.provider, model: ai.model || null,
    claude: { installed: cv.ok, version: cv.ok ? firstLine(cv.out) : null, loggedIn: cv.ok && claudeIn },
    codex: { installed: xv.ok, version: xv.ok ? firstLine(xv.out) : null, loggedIn: xv.ok && xs.ok },
    ollama: { reachable: !!models, models: (models ?? []).map((m) => String(m.name)).slice(0, 50) },
  };
}

// Probes (CLI spawns + an Ollama request) run at most every PROBE_MS, or sooner when the owner opens the AI page (requestProbe).
const PROBE_MS = 5 * 60_000;
let probe: { at: number; caps: Promise<Caps> } | undefined;
/** Owner opened GET /api/ai: ask workers to re-probe on their next beat. One statement, at most once a minute. */
export const requestProbe = () => q(`INSERT INTO app_settings (key, value) VALUES ('ai_probe', '{}') ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value, updated_at = now() WHERE app_settings.updated_at < now() - interval '1 minute'`);

/** Heartbeat every minute; render-only workers run no LLM, so they publish their role without probing. */
export async function publishHeartbeat(role: string): Promise<void> {
  let info: Caps | Record<string, never> = {};
  if (role !== "render") {
    const [asked] = await q<{ at: Date }>(`SELECT updated_at AS at FROM app_settings WHERE key = 'ai_probe'`);
    if (!probe || Date.now() - probe.at > PROBE_MS || (asked && asked.at.getTime() > probe.at)) probe = { at: Date.now(), caps: capabilities() };
    // Not cached with the probe: whether the owner is at this computer right now (AI_WHEN_ACTIVE).
    info = { ...(await probe.caps), active: config.AI_WHEN_ACTIVE ? await ownerAtComputer() : null };
  }
  await q(`INSERT INTO worker_heartbeats (id, role, info) VALUES ($1, $2, $3)
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, info = EXCLUDED.info, seen_at = now()`, [`${os.hostname()}:${process.pid}`, role, JSON.stringify(info)]);
  await q(`DELETE FROM worker_heartbeats WHERE seen_at < now() - interval '1 day'`);
}

/** GET /api/ai: the current engine, which providers could work now (and why not), and live workers. */
export async function aiStatus() {
  const stored = await loadStored();
  const current = resolveAi(stored);
  const workers = await q<{ id: string; role: string; info: Caps | Record<string, never>; seen_at: Date }>(
    `SELECT id, role, info, seen_at FROM worker_heartbeats WHERE seen_at > now() - interval '3 minutes' ORDER BY seen_at DESC`);
  const llm = workers.filter((w) => w.role !== "render").map((w) => w.info as Caps);
  const check = (p: Provider): [boolean, string] => {
    if (!llm.length) return [false, "No AI worker is running (start it with npm run worker)."];
    if (p === "ollama") return llm.some((c) => c.ollama.reachable) ? [true, "A worker reaches Ollama."] : [false, "No worker can reach Ollama."];
    if (isCli(p)) {
      const k = p === "claude-cli" ? "claude" : "codex";
      if (!llm.some((c) => c[k].installed)) return [false, `The ${k} CLI isn't installed where the worker runs (run the worker on the host).`];
      return llm.some((c) => c[k].loggedIn) ? [true, `${k} is installed and logged in.`] : [false, `${k} is installed but not logged in: run "${k} login" on the worker host.`];
    }
    // API providers: the key/base URL this provider would use (the stored one only if it's the stored provider).
    const ai = resolveAi(stored?.provider === p ? stored : { provider: p });
    if (p === "openai-compatible" && !ai.baseUrl) return [false, "Set a base URL."];
    if (p !== "openai-compatible" && !ai.apiKey) return [false, "Add an API key."];
    return [true, "Configured."];
  };
  return {
    current: aiView(current),
    available: PROVIDERS.map((id) => { const [ready, reason] = check(id); return { id, label: LABELS[id], ready, reason }; }),
    presets: PRESETS,
    workers: workers.map((w) => ({ id: w.id, role: w.role, seenAt: w.seen_at, ...w.info })),
  };
}

// --- "Test connection": one tiny structured call on a worker ---
const TESTS_PER_HOUR = 20;
const REAP_TESTS = `UPDATE ai_tests SET status = 'failed', error = 'worker lost', updated_at = now() WHERE status IN ('queued', 'running') AND updated_at < now() - interval '15 minutes'`;

/** Owner: test the owner's engine. `userId` (an unverified user): test their own engine. */
export async function requestAiTest(userId?: string): Promise<{ id: string } | "rate_limited"> {
  await q(REAP_TESTS);
  // ponytail: count-then-insert without a lock; a race costs one extra tiny call.
  const [{ n }] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM ai_tests WHERE created_at > now() - interval '1 hour' AND user_id IS NOT DISTINCT FROM $1`, [userId ?? null]);
  if (n >= TESTS_PER_HOUR) return "rate_limited";
  const ai = userId ? ownEngine(await access(userId)) : resolveAi(await loadStored());
  if (!ai) throw new OwnAiRequired();
  const [{ id }] = await q<{ id: string }>(`INSERT INTO ai_tests (provider, model, user_id) VALUES ($1, $2, $3) RETURNING id`, [ai.provider, ai.model || null, userId ?? null]);
  try {
    await (await getBoss()).send("ai-test", { id }, { retryLimit: 0, expireInSeconds: 600 });
  } catch (e) {
    await q(`UPDATE ai_tests SET status = 'failed', error = 'Could not queue the test.', updated_at = now() WHERE id = $1`, [id]);
    throw e;
  }
  return { id };
}

/** Worker: run the test with the freshly read settings; store latency or a redacted error. */
export async function runAiTest(id: string): Promise<void> {
  const [row] = await q<{ user_id: string | null }>(`UPDATE ai_tests SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING user_id`, [id]);
  if (!row) return;
  if (row.user_id) {
    forgetUserAi(row.user_id);
    return aiUser.run(row.user_id, () => testCall(id));
  }
  forgetAi();
  return testCall(id);
}
async function testCall(id: string): Promise<void> {
  const ai = await currentAi().catch(() => null);
  if (!ai) {
    await q(`UPDATE ai_tests SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [id, OWN_AI_REQUIRED]);
    return;
  }
  const t0 = performance.now();
  try {
    await llmObject(z.object({ ok: z.boolean() }), { task: "ping" }, "You are a connection test. Answer with JSON only.", 'Return {"ok": true}.');
    await q(`UPDATE ai_tests SET status = 'ready', latency_ms = $2, updated_at = now() WHERE id = $1`, [id, Math.round(performance.now() - t0)]);
  } catch (e) {
    const error = redact(e instanceof Error ? e.message : String(e), ai.apiKey);
    console.error(`[ai-test] ${id} failed (${ai.provider}): ${error}`);
    await q(`UPDATE ai_tests SET status = 'failed', latency_ms = $2, error = $3, updated_at = now() WHERE id = $1`, [id, Math.round(performance.now() - t0), error]);
  }
}
