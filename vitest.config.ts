import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    // Hermetic: never hit optional live services from a developer .env (config never overrides already-set vars).
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://primer:primer@localhost:5433/primer_test", CRAWL4AI_URL: "", YOUTUBE_API_KEY: "", SEARXNG_URL: "", GITHUB_TOKEN: "", LLM_PROVIDER: "mock", EMBED_MODE: "fake" },
    globalSetup: ["./test/global-setup.ts"],
    environment: "node", testTimeout: 60_000, fileParallelism: false },
});
