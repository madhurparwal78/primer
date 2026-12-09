import { describe, expect, it } from "vitest";
import { AiInput, baseUrlProblem, decrypt, encrypt, PROVIDERS } from "@/lib/ai-settings";

describe("stored key decryption", () => {
  it("round-trips and rejects short or truncated blobs", () => {
    const blob = encrypt("sk-test-123");
    expect(decrypt(blob)).toBe("sk-test-123");
    expect(() => decrypt(`v1:${Buffer.alloc(27).toString("base64")}`)).toThrow(/too short/);
    const b = Buffer.from(blob.slice(3), "base64");
    expect(() => decrypt(`v1:${Buffer.concat([b.subarray(0, 20)]).toString("base64")}`)).toThrow();
    // a 4-byte tag would pass GCM without authTagLength; with it pinned the tampered blob fails
    expect(() => decrypt(`v1:${Buffer.concat([b.subarray(0, 16), b.subarray(28)]).toString("base64")}`)).toThrow();
  });
});

describe("owner base URL policy", () => {
  it("https for keyed providers; http only for Ollama or a loopback OpenAI-compatible server", () => {
    expect(baseUrlProblem("anthropic", "https://api.anthropic.com")).toBeNull();
    expect(baseUrlProblem("anthropic", "http://api.anthropic.com")).toBe("base_url_insecure");
    expect(baseUrlProblem("openai-compatible", "http://api.groq.com/openai/v1")).toBe("base_url_insecure");
    expect(baseUrlProblem("openai-compatible", "http://localhost:8080/v1")).toBeNull();
    expect(baseUrlProblem("openai-compatible", "http://127.0.0.1:8080/v1")).toBeNull();
    expect(baseUrlProblem("openai-compatible", "http://[::1]:8080/v1")).toBeNull();
    expect(baseUrlProblem("ollama", "http://192.168.1.5:11434/api")).toBeNull();
  });
  it("blocks link-local, metadata, unspecified and non-http(s) for every provider that takes a URL", () => {
    for (const p of ["ollama", "anthropic", "openai-compatible"] as const) {
      for (const u of ["http://169.254.169.254/latest", "https://169.254.169.254", "http://2852039166/", "http://[fe80::1]/", "http://[fd00:ec2::254]/",
        "http://0.0.0.0:11434", "http://[::]/", "http://[::ffff:169.254.169.254]/", "https://metadata.google.internal/", "ftp://x.example/", "not a url"]) {
        expect([p, u, baseUrlProblem(p, u)]).toEqual([p, u, "base_url_blocked"]);
      }
    }
  });
  it("model ids are plain ids, never something a CLI would read as a flag", () => {
    for (const m of ["qwen3:4b", "gpt-4o", "meta-llama/Llama-3.1-8B-Instruct", "claude-sonnet-4-5@20250929", ""]) expect(AiInput.safeParse({ provider: "ollama", model: m }).success).toBe(true);
    for (const m of ["--dangerously-skip-permissions", "-x", "gpt 4o", "a;rm"]) expect(AiInput.safeParse({ provider: "claude-cli", model: m }).success).toBe(false);
  });
  it("rejects a base URL for providers that ignore it", () => {
    for (const p of PROVIDERS.filter((x) => !["ollama", "anthropic", "openai-compatible"].includes(x))) {
      expect(baseUrlProblem(p, "https://generativelanguage.googleapis.com")).toBe("base_url_unused");
    }
  });
});
