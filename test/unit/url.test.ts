import { describe, expect, it } from "vitest";
import { canonicalUrl, queryHash } from "@/lib/url";

describe("canonicalUrl", () => {
  it("normalizes generic URLs", () => {
    expect(canonicalUrl("http://WWW.Example.com/a/b/?utm_source=x&b=2&a=1&ref=hn&fbclid=1&gclid=2#frag")).toBe("https://example.com/a/b?a=1&b=2");
    expect(canonicalUrl("https://example.com/")).toBe("https://example.com/");
    expect(canonicalUrl("https://example.com")).toBe("https://example.com/");
  });
  it("canonicalizes arXiv", () => {
    for (const u of ["http://arxiv.org/abs/2401.01234v2", "https://arxiv.org/pdf/2401.01234v3.pdf", "https://arxiv.org/pdf/2401.01234", "https://www.arxiv.org/abs/2401.01234"])
      expect(canonicalUrl(u)).toBe("https://arxiv.org/abs/2401.01234");
    expect(canonicalUrl("https://arxiv.org/abs/cs/0112017v1")).toBe("https://arxiv.org/abs/cs/0112017");
  });
  it("canonicalizes YouTube", () => {
    for (const u of ["https://youtu.be/dQw4w9WgXcQ?t=10", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&utm_source=x"])
      expect(canonicalUrl(u)).toBe("https://youtube.com/watch?v=dQw4w9WgXcQ");
  });
  it("hashes queries case/space-insensitively", () => {
    expect(queryHash("arxiv", "  RAG ")).toBe(queryHash("arxiv", "rag"));
    expect(queryHash("hn", "rag")).not.toBe(queryHash("arxiv", "rag"));
    expect(queryHash("hn", "rag")).toMatch(/^[0-9a-f]{64}$/);
  });
});
