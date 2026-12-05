import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseHn } from "@/lib/connectors/hn";

describe("parseHn", () => {
  const items = parseHn(JSON.parse(readFileSync(new URL("../fixtures/hn.json", import.meta.url), "utf8")));
  it("maps hits to news items", () => {
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ type: "news", source: "hn", url: "https://blog.rust-lang.org/2024/rust-2024.html", title: "Rust 2024 edition released", text: "Rust 2024 edition released", publishedAt: "2024-03-01T12:00:00.000Z" });
  });
  it("falls back to the HN item url and strips story html", () => {
    expect(items[1].url).toBe("https://news.ycombinator.com/item?id=39000002");
    expect(items[1].text).toBe("Ask HN: Learning Rust in 2024? What are the best resources? Thanks!");
  });
});
