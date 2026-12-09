import { describe, expect, it } from "vitest";

describe("env-clean (H1)", () => {
  it("an empty ANTHROPIC_BASE_URL is dropped before @ai-sdk/anthropic builds its default provider on import", async () => {
    process.env.ANTHROPIC_BASE_URL = "";
    await expect(import("@/lib/llm")).resolves.toBeDefined();
    expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined();
    await expect(import("@ai-sdk/anthropic")).resolves.toBeDefined();
  });
});
