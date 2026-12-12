import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    // Hermetic: never hit optional live services from a developer .env (config never overrides already-set vars).
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://primer:primer@localhost:5433/primer_test", CRAWL4AI_URL: "", YOUTUBE_API_KEY: "", SEARXNG_URL: "", GITHUB_TOKEN: "", LLM_PROVIDER: "mock", EMBED_MODE: "fake",
      // budgets/sidecars a developer .env may tune (config never overrides already-set vars)
      MAX_LLM_CALLS: "10",
      // auth: never inherit the dev .env invite code / owner
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123", INVITE_CODE: "", OWNER_EMAIL: "", PUBLIC_URL: "", MAX_ANIMATIONS: "3", ENRICH_BATCH: "", ANIMATOR_URL: "", MEDIA_DIR: "", DEEPDIVE_PREGEN: "0",
      // a host owner may run with AI_WHEN_ACTIVE=true; tests use the engine without waiting for them
      AI_WHEN_ACTIVE: "" },
    globalSetup: ["./test/global-setup.ts"],
    environment: "node", testTimeout: 60_000, fileParallelism: false },
});
