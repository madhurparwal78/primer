import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { parseWikipedia } from "@/lib/connectors/wikipedia";

describe("parseWikipedia", () => {
  const raw = JSON.parse(readFileSync("test/fixtures/wikipedia.json", "utf8"));
  it("returns articles in search-rank order with license + attribution, skipping empty extracts", () => {
    const items = parseWikipedia(raw);
    expect(items.map((i) => i.title)).toEqual(["Sourdough", "Pre-ferment"]);
    expect(items[0]).toMatchObject({
      type: "article", source: "wikipedia", url: "https://en.wikipedia.org/wiki/Sourdough",
      license: "CC BY-SA 4.0", attribution: "Wikipedia contributors",
    });
    expect(items[1].text).toBe("A pre-ferment (also known as bread starter) is a fermentation starter used in indirect methods of bread making. It may also be called mother dough.");
  });
  it("tolerates an empty response", () => {
    expect(parseWikipedia({})).toEqual([]);
  });
});
