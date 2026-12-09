import { describe, expect, it } from "vitest";
import { descriptionWords, isStub } from "@/lib/feed";
import { parseMarkdownLinks, stripBreadcrumb } from "@/lib/connectors/curated";

const resource = (over: { title?: string; summary?: string; about?: string | null }) => ({
  type: "resource", title: over.title ?? "Awesome Rust", summary: over.summary ?? "", about: over.about ?? null,
  learn: "Find crates by category", keyPoints: ["Lots of links", "Kept up to date"],
});

describe("resource stub rule (F3b)", () => {
  it("7 description words is a stub, 8 is not, whatever learn/keyPoints say", () => {
    expect(isStub(resource({ summary: "one two three four five six seven" }))).toBe(true);
    expect(isStub(resource({ summary: "one two three four five six seven eight" }))).toBe(false);
    expect(isStub(resource({ about: "one two three four five six seven eight" }))).toBe(false);
  });
  it("'Curated list:' and the title's words don't count", () => {
    expect(descriptionWords("Curated list: Awesome Rust crates for web servers and async runtimes", "Awesome Rust")).toBe(7);
    expect(isStub(resource({ summary: "Curated list: Awesome Rust crates for web servers and async runtimes" }))).toBe(true);
    expect(isStub(resource({ title: "Austin", summary: "Austin" }))).toBe(true);
  });
  it("either about or summary can carry the description", () => {
    expect(isStub(resource({ summary: "short", about: "A guide to the crates people actually use for building web services" }))).toBe(false);
  });
  it("other card types keep the old rule", () => {
    expect(isStub({ type: "article", title: "K-means", summary: "k-means groups points.", about: null, learn: null, keyPoints: ["x"] })).toBe(false);
  });
});

describe("curated breadcrumbs (Q3/Q12)", () => {
  it("strips the list's heading path and the repeated title, keeps the real description", () => {
    expect(stripBreadcrumb("BY SUBJECT > 0 - Meta-Lists: Bento", "Bento")).toBe("");
    expect(stripBreadcrumb("Awesome Python > Projects > HTTP Clients: requests - HTTP for Humans.", "requests")).toBe("HTTP for Humans.");
    expect(stripBreadcrumb("Awesome Python > Web: Django, the framework for perfectionists", "Flask")).toBe("Django, the framework for perfectionists");
    expect(stripBreadcrumb("Curated list: Awesome Rust", "Awesome Rust")).toBe("");
    expect(stripBreadcrumb("Security > ML: HackingNeuralNetworks is a small course on attacks", "HackingNeuralNetworks"))
      .toBe("HackingNeuralNetworks is a small course on attacks");
    expect(stripBreadcrumb("A plain description: with a colon but no path", "Thing")).toBe("A plain description: with a colon but no path");
  });
  it("path segments don't count as description words", () => {
    expect(isStub(resource({ title: "Bento", summary: "BY SUBJECT > 0 - Meta-Lists: Bento" }))).toBe(true);
    expect(isStub(resource({ title: "Bento", summary: "Awesome Lists > Programming > Meta Lists > Big Collections: Bento" }))).toBe(true);
    expect(isStub(resource({ title: "requests", summary: "Awesome Python > HTTP: requests - HTTP for Humans, a simple and elegant library for web calls" }))).toBe(false);
    expect(isStub(resource({ title: "Austin", summary: "A fast Python frame stack sampler for CPython with no instrumentation needed" }))).toBe(false);
  });
  it("ingestion stores only the description as the summary; text keeps the path for matching", () => {
    const md = "# Awesome Python\n## Projects\n- [requests](https://requests.example) - HTTP for Humans.\n";
    const [it] = parseMarkdownLinks(md, "github:vinta/awesome-python", "CC-BY-4.0");
    expect(it.summary).toBe("HTTP for Humans.");
    expect(it.text).toBe("Awesome Python > Projects: requests HTTP for Humans.");
    const [bare] = parseMarkdownLinks(md, "github:x/unlicensed", "");
    expect(bare.summary).toBe("");
  });
});

describe("clean", () => {
  it("drops a space before punctuation, keeps ordinary text", async () => {
    const { clean } = await import("@/components/text");
    expect(clean("Specialized analysis : deep dives ; done !")).toBe("Specialized analysis: deep dives; done!");
    expect(clean("ratio a:b and 3.5")).toBe("ratio a:b and 3.5");
  });
});
