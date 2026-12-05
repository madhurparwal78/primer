import { beforeAll, describe, expect, it } from "vitest";
import { cosine, embed } from "@/lib/embed";

describe("fake embed", () => {
  beforeAll(() => { process.env.EMBED_MODE = "fake"; });
  it("is deterministic, 384-d and normalized", async () => {
    const [a, b] = await embed(["Rust ownership model", "rust OWNERSHIP model"]);
    expect(a).toHaveLength(384);
    expect(a).toEqual(b);
    expect(Math.hypot(...a)).toBeCloseTo(1, 6);
  });
  it("gives positive cosine for shared words, ~0 for disjoint", async () => {
    const [a, b, c] = await embed(["learn rust programming", "rust programming book", "baking sourdough bread"]);
    expect(cosine(a, b)).toBeGreaterThan(0.3);
    expect(cosine(a, a)).toBeCloseTo(1, 6);
    expect(cosine(a, c)).toBeLessThan(cosine(a, b));
  });
});
