import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { stopBoss } from "@/lib/research/enqueue";
import { currentAi, decrypt, encrypt, forgetAi, publishHeartbeat, redact, runAiTest } from "@/lib/ai-settings";
import { DELETE as aiDelete, GET as aiGet, PUT as aiPut } from "@/app/api/ai/route";
import { GET as currentGet } from "@/app/api/ai/current/route";
import { POST as testPost } from "@/app/api/ai/test/route";
import { GET as testGet } from "@/app/api/ai/test/[id]/route";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");

type U = { cookie: string; id: string };
async function signUp(email: string): Promise<U> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}
const req = (u: U, method = "GET", body?: unknown) =>
  new Request("http://x", { method, headers: { cookie: u.cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const put = (u: U, body: unknown) => aiPut(req(u, "PUT", body));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const KEY = "sk-test-0123456789abcdefSECRET"; // gitleaks:allow (fake test key)

let O: U, B: U;
beforeAll(async () => {
  O = await signUp("owner-ai@example.com");
  B = await signUp("user-ai@example.com");
  await q(`UPDATE users SET role = 'user' WHERE role = 'owner'`); // another file's owner may be left over (users_one_owner)
  await q(`UPDATE users SET role = 'owner' WHERE id = $1`, [O.id]);
  await q(`DELETE FROM app_settings`);
  forgetAi();
});
afterAll(async () => {
  await q(`DELETE FROM app_settings`);
  for (const u of [O, B]) { await q(`DELETE FROM users WHERE id = $1`, [u.id]); await q(`DELETE FROM "user" WHERE id = $1`, [u.id]); } // the owner row would block auth.test's owner claim
  await stopBoss();
  await pool.end();
});

describe("AI settings", () => {
  it("API keys: AES-256-GCM round trip; tampering or another secret fails", () => {
    const c = encrypt(KEY);
    expect(c).toMatch(/^v1:/);
    expect(c).not.toContain(KEY);
    expect(encrypt(KEY)).not.toBe(c); // random IV
    expect(decrypt(c)).toBe(KEY);
    const b = Buffer.from(c.slice(3), "base64");
    b[b.length - 1] ^= 1;
    expect(() => decrypt(`v1:${b.toString("base64")}`)).toThrow();
    const saved = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "another-secret-another-secret-another-0";
    try { expect(() => decrypt(c)).toThrow(); } finally { process.env.BETTER_AUTH_SECRET = saved; }
    expect(redact(`401 for key ${KEY} Bearer abc.def`, KEY)).toBe("401 for key [redacted] Bearer [redacted]");
  });

  it("owner only: everyone else gets 403 (and never sees the owner's tests)", async () => {
    expect((await aiGet(new Request("http://x"))).status).toBe(401);
    for (const res of [await aiGet(req(B)), await put(B, { provider: "ollama", model: "x" }), await testPost(req(B, "POST"))]) {
      expect([res.status, (await res.json()).code]).toEqual([403, "owner_only"]);
    }
    expect((await testGet(req(B), ctx("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await aiDelete(req(B, "DELETE"))).status).toBe(403);
  });

  it("GET /api/ai/current: any signed-in user sees {provider, model} only; DELETE resets to .env", async () => {
    expect((await currentGet(new Request("http://x"))).status).toBe(401);
    await put(O, { provider: "openai-compatible", model: "llama-3.3-70b", baseUrl: "https://api.groq.com/openai/v1", apiKey: KEY });
    expect(await (await currentGet(req(B))).json()).toEqual({ provider: "openai-compatible", model: "llama-3.3-70b", own: false });
    const res = await aiDelete(req(O, "DELETE"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ provider: "mock", apiKey: "not set", source: "env" });
    expect(await q(`SELECT 1 FROM app_settings WHERE key = 'ai'`)).toHaveLength(0); // the encrypted key is gone too
    const cur = await (await currentGet(req(B))).json();
    expect([cur.provider, Object.keys(cur)]).toEqual(["mock", ["provider", "model", "own"]]); // model: .env LLM_MODEL
  });

  it("resolution: DB setting > .env; keys stored encrypted, never returned, dropped when the endpoint changes", async () => {
    expect(await currentAi()).toMatchObject({ provider: "mock", source: "env" });
    expect((await put(O, { provider: "anthropic", apiKey: KEY })).status).toBe(400); // no model for anthropic in .env
    expect((await put(O, { provider: "openai-compatible", model: "m" })).status).toBe(400); // no base URL
    expect((await put(O, { provider: "openai-compatible", model: "m", baseUrl: "file:///etc/passwd" })).status).toBe(400);

    const res = await put(O, { provider: "openai-compatible", model: "llama-3.3-70b", baseUrl: "https://api.groq.com/openai/v1", apiKey: KEY });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ provider: "openai-compatible", model: "llama-3.3-70b", baseUrl: "https://api.groq.com/openai/v1", apiKey: "set", source: "app" });
    const [row] = await q<{ value: { apiKey: string } }>(`SELECT value FROM app_settings WHERE key = 'ai'`);
    expect(JSON.stringify(row.value)).not.toContain(KEY);
    expect(await currentAi()).toMatchObject({ provider: "openai-compatible", apiKey: KEY, source: "app" });
    const body = JSON.stringify(await (await aiGet(req(O))).json());
    expect(body).not.toContain(KEY);
    expect(body).not.toContain(row.value.apiKey);

    // Same endpoint, new model: key kept. New endpoint without a key: the old key is not sent there.
    await put(O, { provider: "openai-compatible", model: "other", baseUrl: "https://api.groq.com/openai/v1" });
    expect((await currentAi()).apiKey).toBe(KEY);
    await put(O, { provider: "openai-compatible", model: "grok", baseUrl: "https://api.x.ai/v1" });
    expect((await currentAi()).apiKey).toBeUndefined();

    // DB fields fall back to .env per provider: ollama without a base URL uses OLLAMA_BASE_URL.
    process.env.OLLAMA_BASE_URL = "http://127.0.0.1:9/api";
    await put(O, { provider: "ollama", model: "qwen3:4b" });
    expect(await currentAi()).toEqual({ provider: "ollama", model: "qwen3:4b", baseUrl: "http://127.0.0.1:9/api", apiKey: undefined, source: "app" });
    await put(O, { provider: "claude-cli" }); // CLIs need no model
    expect(await currentAi()).toMatchObject({ provider: "claude-cli", model: "" });
  });

  it("worker heartbeat: CLIs and Ollama detection shown with readiness reasons", async () => {
    const saved = process.env.PATH;
    process.env.PATH = mkdtempSync(`${tmpdir()}/primer-nocli-`); // hermetic: no claude/codex
    try { await publishHeartbeat("llm"); } finally { process.env.PATH = saved; }
    const s = await (await aiGet(req(O))).json();
    const w = s.workers.find((x: { role: string }) => x.role === "llm");
    expect(w).toMatchObject({ provider: "claude-cli", claude: { installed: false, loggedIn: false }, ollama: { reachable: false, models: [] } });
    const by = Object.fromEntries(s.available.map((a: { id: string }) => [a.id, a]));
    expect(by["claude-cli"]).toMatchObject({ ready: false, reason: expect.stringMatching(/isn't installed/) });
    expect(by.ollama.ready).toBe(false);
    expect(by.google).toMatchObject({ ready: false, reason: "Add an API key." });
    expect(s.presets.map((p: { label: string }) => p.label)).toEqual(["xAI", "Groq", "OpenRouter"]);
  });

  it("test connection: 202, the worker runs a tiny call through the current engine; errors are redacted", async () => {
    await q(`DELETE FROM app_settings`); // back to .env: the mock provider
    forgetAi();
    const res = await testPost(req(O, "POST"));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    expect(await (await testGet(req(O), ctx(id))).json()).toMatchObject({ status: "queued", provider: "mock" });
    await runAiTest(id);
    const ok = await (await testGet(req(O), ctx(id))).json();
    expect(ok).toMatchObject({ status: "ready", provider: "mock" });
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);

    await put(O, { provider: "openai-compatible", model: "m", baseUrl: "http://127.0.0.1:9/v1", apiKey: KEY }); // nothing listens
    const { id: bad } = await (await testPost(req(O, "POST"))).json();
    await runAiTest(bad);
    const failed = await (await testGet(req(O), ctx(bad))).json();
    expect(failed.status).toBe("failed");
    expect(failed.error).toBeTruthy();
    expect(JSON.stringify(failed)).not.toContain(KEY);
    expect((await testGet(req(O), ctx("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });
});
