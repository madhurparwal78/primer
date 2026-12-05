import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMarkdownLinks } from "@/lib/connectors/curated";

describe("parseMarkdownLinks", () => {
  const items = parseMarkdownLinks(readFileSync(new URL("../fixtures/curated.md", import.meta.url), "utf8"), "github:o/r", "CC-BY-4.0");
  it("extracts list links with heading paths, skipping TOC, anchors and badges", () => {
    expect(items.map((i) => i.url)).toEqual([
      "https://doc.rust-lang.org/book/",
      "https://doc.rust-lang.org/rust-by-example/",
      "https://docs.python.org/3/library/asyncio.html",
      "https://example.com/clrs/",
      "https://example.edu/intro-cs",
      "https://example.org/fish",
    ]);
  });
  it("builds topicHint, text and attribution", () => {
    expect(items[0]).toMatchObject({
      type: "resource", curated: true, source: "github:o/r", license: "CC-BY-4.0", attribution: "via o/r", title: "The Rust Book",
      topicHint: "Awesome Learning > Languages > Rust", text: "Awesome Learning > Languages > Rust: The Rust Book The official Rust book.",
    });
    expect(items[1].text).toBe("Awesome Learning > Languages > Rust: Rust by Example");
    expect(items[2]).toMatchObject({ topicHint: "Awesome Learning > Languages > Python > Async", text: "Awesome Learning > Languages > Python > Async: asyncio docs Official docs for asyncio." });
    expect(items[3].topicHint).toBe("Awesome Learning > Algorithms");
    expect(items[4]).toMatchObject({ title: "Intro to CS", topicHint: "Awesome Learning > Courses" });
    expect(items[5]).toMatchObject({ title: "fish", text: "Awesome Learning > Shell tools: fish smart shell" });
  });
});

describe("unlicensed lists", () => {
  it("keep titles, links and sections but never copy descriptions", () => {
    const md = "# List\n## Tools\n- [fish](https://fishshell.com) - a smart and user-friendly shell\n";
    const [it] = parseMarkdownLinks(md, "github:o/r", "");
    expect(it).toMatchObject({ title: "fish", topicHint: "List > Tools", text: "List > Tools: fish", license: undefined });
  });
});

describe("numbered table rows", () => {
  it("reads a link in the cell after a day/lesson number (30-Days-Of-Python, ai-engineering-from-scratch)", () => {
    const md = "## Days\n| # | Topic |\n|---|---|\n| 02  |  [Variables](./02_Day/02.md)|\n| 03 | [Operators](./03_Day/03.md) |\n";
    const items = parseMarkdownLinks(md, "github:o/r", "", "https://github.com/o/r/blob/master/");
    expect(items.map((i) => [i.title, i.url])).toEqual([
      ["Variables", "https://github.com/o/r/blob/master/02_Day/02.md"],
      ["Operators", "https://github.com/o/r/blob/master/03_Day/03.md"],
    ]);
  });
});
