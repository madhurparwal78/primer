import { describe, expect, it } from "vitest";
import { HELP, tipText, type TipId } from "@/lib/help";

describe("HELP copy", () => {
  const pages = Object.entries(HELP);

  it("gives every page a guide of 3 to 5 non-empty steps", () => {
    for (const [page, { guide }] of pages) {
      expect(guide.title, page).not.toBe("");
      expect(guide.steps.length, page).toBeGreaterThanOrEqual(3);
      expect(guide.steps.length, page).toBeLessThanOrEqual(5);
      for (const s of guide.steps) expect(s.trim(), page).not.toBe("");
    }
  });

  it("keeps every tip between 1 and 240 characters", () => {
    for (const [page, { tips }] of pages)
      for (const [id, text] of Object.entries(tips as Record<string, string>)) {
        expect(text.length, `${page}.${id}`).toBeGreaterThan(0);
        expect(text.length, `${page}.${id}`).toBeLessThanOrEqual(240);
      }
  });

  it("resolves tip ids, including the Jobs tips placed by the filters work", () => {
    const ids: TipId[] = ["jobs.fit", "jobs.sources", "jobs.companyBoards", "jobs.daily", "jobs.salary", "feed.verdict", "settings.aiEngine"];
    for (const id of ids) expect(tipText(id)).toBe((HELP[id.split(".")[0] as keyof typeof HELP].tips as Record<string, string>)[id.split(".")[1]]);
  });
});
