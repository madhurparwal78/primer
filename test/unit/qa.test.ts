import { describe, it, expect } from "vitest";
import { z } from "zod";
import { masteryOf, rankAndArrange } from "@/lib/feed";
import { cleanTitle, gateCard, isBlockedUrl, cleanSourceText, publisherLabel, humanSources, jaccard } from "@/lib/rag";
import { nameTheSource } from "@/lib/research/pipeline";
import { distinctSubtitle } from "@/lib/research/deepdive-job";
import { citeParagraphs, gradeSlides, uniqueFlowSlides } from "@/lib/deepdive";
import { readJson, route, invalid } from "@/lib/http";
import { keywords } from "@/lib/resume";
import type { ContentType, FeedCandidate } from "@/lib/types";

const cand = (id: string, extra: Partial<FeedCandidate> = {}): FeedCandidate => ({
  id, type: "article" as ContentType, title: id, summary: "", url: `https://${id}.test/a`, externalId: null, source: "t", topic: null,
  difficulty: null, quality: 0.5, curated: false, relevance: 0.5, publishedAt: null, about: null, learn: null, keyPoints: ["k".repeat(40)],
  flow: null, role: "concept", ...extra,
});
const rng = () => 0.5;

describe("B1 mastery only from recall", () => {
  it("views never raise mastery; answers do", () => {
    expect(masteryOf({ views: 500, correct: 0, wrong: 0 })).toBe(0);
    expect(masteryOf({ views: 0, correct: 4, wrong: 0 })).toBeCloseTo(5 / 6);
    expect(masteryOf({ views: 0, correct: 0, wrong: 0, gotIt: 4 })).toBe(masteryOf({ views: 0, correct: 4, wrong: 0 }));
    expect(masteryOf({ views: 0, correct: 1, wrong: 0 })).toBeLessThan(masteryOf({ views: 0, correct: 4, wrong: 0 })); // little evidence
  });
});

describe("M4 session shape", () => {
  it("at most 3 cards per source domain", () => {
    const cs = Array.from({ length: 10 }, (_, i) => cand(`a${i}`, { url: `https://same.example/${i}`, relevance: 0.9 }))
      .concat(Array.from({ length: 10 }, (_, i) => cand(`b${i}`, { relevance: 0.3 })));
    const out = rankAndArrange(cs, {}, { rng, size: 10, exploreRate: 0 });
    expect(out.filter((c) => c.url.includes("same.example"))).toHaveLength(3);
  });
  it("never more than 3 cards of one topic in a row when several topics exist", () => {
    const cs = ["A", "B"].flatMap((t) => Array.from({ length: 6 }, (_, i) => cand(`${t}${i}`, { topic: t })));
    const out = rankAndArrange(cs, {}, { rng, size: 12, exploreRate: 0, topicOrder: ["A", "B"] });
    expect(out.map((c) => c.topic).join("")).toBe("AAABBBAAABBB");
  });
  it("never opens on a curated link or a card without key points", () => {
    const cs = [cand("cur", { curated: true, relevance: 1, keyPoints: [], role: "concept" }), cand("bare", { relevance: 0.9, keyPoints: [] }),
      cand("good", { relevance: 0.2 })];
    expect(rankAndArrange(cs, {}, { rng, size: 3, exploreRate: 0 })[0].id).toBe("good");
  });
});

describe("M3 junk text", () => {
  it("cleanTitle strips site suffixes and trailing dots, keeps real subtitles, empties fragments", () => {
    expect(cleanTitle("How Vaccines Work | CDC")).toBe("How Vaccines Work");
    expect(cleanTitle("What is a vaccine? - Brainly.in")).toBe("What is a vaccine?");
    expect(cleanTitle("Immune system — WHO")).toBe("Immune system");
    expect(cleanTitle("Kubernetes - Load Balancing Service - GeeksforGeeks")).toBe("Kubernetes - Load Balancing Service");
    expect(cleanTitle("Understanding vaccines | Health | Mayo Clinic")).toBe("Understanding vaccines");
    expect(cleanTitle("Adaptive immunity explained...")).toBe("Adaptive immunity explained");
    expect(cleanTitle("Vaccines - how they work")).toBe("Vaccines - how they work");
    expect(cleanTitle("· 2.")).toBe("");
  });
  it("gateCard: dedupes sentences, drops short / cut-off / near-duplicate key points", () => {
    expect(gateCard({
      summary: "Vaccines train immunity. Vaccines train immunity. Memory lasts.", about: "Vaccines train the immune system", learn: null, flow: null,
      keyPoints: ["Vaccines train the immune system", "Too short", "Antibodies are made by B cells which then lead to", "Memory cells persist for years after vaccination.",
        "Memory cells persist for years after a vaccination.", "Booster doses refresh fading immune memory…"],
    }, "How vaccines train immunity")).toMatchObject({
      summary: "Vaccines train immunity. Memory lasts.", keyPoints: ["Memory cells persist for years after vaccination."],
    });
    expect(jaccard("Memory cells persist for years", "memory cells persist for years")).toBe(1);
  });
  it("blocklist and hashtag-only lines", () => {
    expect(["https://brainly.in/q/1", "https://www.quora.com/x", "https://apps.apple.com/app", "https://play.google.com/store", "https://twitter.com/a", "https://x.com/a",
      "https://www.pinterest.co.uk/p", "https://m.facebook.com/x"].every(isBlockedUrl)).toBe(true);
    expect(["https://www.cdc.gov/vaccines", "https://box.com/x", "https://dropbox.com", "https://wikipedia.org"].some(isBlockedUrl)).toBe(false);
    expect(cleanSourceText("#vaccines #health #immunity\nVaccines teach the immune system to recognise germs.")).toBe("Vaccines teach the immune system to recognise germs.");
  });
});

describe("M2 human labels", () => {
  it("publisherLabel", () => {
    expect(publisherLabel("https://www.cdc.gov/vaccines/basics.html", "searxng")).toBe("CDC");
    expect(publisherLabel("https://en.wikipedia.org/wiki/Vaccine", "wikipedia")).toBe("Wikipedia");
    expect(publisherLabel("https://arxiv.org/abs/2401.1", "arxiv")).toBe("arXiv");
    expect(publisherLabel("https://youtube.com/watch?v=x", "youtube:3b1b")).toBe("3Blue1Brown");
    expect(publisherLabel("https://www.roast28.com/blog/x", "hn:fresh")).toBe("roast28.com");
  });
  it("humanSources: merged labels, correct plurals, zeros dropped, largest first", () => {
    expect(humanSources({ wikipedia: 60, searxng: 11, "hn:fresh": 1, hn: 2, arxiv: 0, "arxiv:fresh": 1, youtube: 0 }))
      .toEqual(["60 Wikipedia articles", "11 web pages", "3 discussions", "1 research paper"]);
  });
});

describe("M5 / deep dive text", () => {
  it("quizzes name their source instead of 'this guide'", () => {
    expect(nameTheSource({ question: "According to this guide, what do B cells make?", explanation: "As the article says, antibodies." }, "Vaccines 101")?.question)
      .toBe('According to "Vaccines 101", what do B cells make?');
  });
  it("subtitle differs from the title", () => {
    expect(distinctSubtitle("How Vaccines Work", "How vaccines work", "## Why\n\nVaccines teach your immune system to spot germs early [1].")).toBe("Vaccines teach your immune system to spot germs early.");
    expect(distinctSubtitle("A short tour of immune memory", "How vaccines work", "")).toBe("A short tour of immune memory");
  });
  it("one slide per flow step: the same flow is not walked again", () => {
    const flow = ["Antigen is introduced", "B cells make antibodies", "Memory cells remember"];
    const ctx = "Antigen is introduced. B cells make antibodies. Memory cells remember the antigen.";
    const slides = gradeSlides(Array.from({ length: 5 }, (_, i) => ({ title: `S${i}`, points: ["B cells make antibodies"], visual: "flow", focus: 0 })), flow, false, ctx)!;
    expect(slides.filter((x) => x.visual === "flow")).toHaveLength(1);
  });
});

describe("deep dive citations and legacy slides", () => {
  it("uncited paragraphs cite the source they share the most terms with; cited/ungrounded/headings untouched", () => {
    const texts = ["Vaccines train antibodies against measles viruses using weakened germs.", "Herd immunity protects communities when vaccination coverage stays high."];
    const md = "## Why\n\nWeakened germs train antibodies against measles.\n\nHerd immunity protects communities when coverage stays high.\n\nAlready cited [1].\n\nUnrelated sentence about cooking pasta.";
    expect(citeParagraphs(md, texts)).toBe("## Why\n\nWeakened germs train antibodies against measles. [1]\n\nHerd immunity protects communities when coverage stays high. [2]\n\nAlready cited [1].\n\nUnrelated sentence about cooking pasta.");
  });
  it("uniqueFlowSlides keeps one slide per flow step", () => {
    const s = (focus: number, visual: "flow" | "none" = "flow") => ({ title: `t${focus}`, points: ["p"], visual, focus });
    expect(uniqueFlowSlides([s(0), s(1), s(0), s(5, "none"), s(1)]).map((x) => x.title)).toEqual(["t0", "t1", "t5"]);
  });
});

describe("M1 friendly API errors", () => {
  it("readJson: 415 for non-JSON, friendly field message + stable code for zod errors", async () => {
    const S = z.object({ minutesPerDay: z.number().min(5).max(240) });
    const r1 = await readJson(new Request("http://t", { method: "POST", body: "x" }), S);
    expect("response" in r1 && r1.response.status).toBe(415);
    const r2 = await readJson(new Request("http://t", { method: "POST", headers: { "content-type": "application/json" }, body: '{"minutesPerDay": 999}' }), S,
      { minutesPerDay: "Pick between 5 and 240 minutes." });
    expect("response" in r2 && (await r2.response.json())).toEqual({ error: "Pick between 5 and 240 minutes.", code: "invalid_minutes_per_day" });
    const r3 = invalid(S.safeParse({}).error!);
    expect(await r3.json()).toEqual({ error: "Some of that doesn't look right. Please check it and try again.", code: "invalid_minutes_per_day" });
  });
  it("route(): unexpected errors become a friendly 500 JSON", async () => {
    const h = route(async () => { throw new Error("pg: relation does not exist"); });
    const res = await h();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Something went wrong on our side. Please try again in a moment.", code: "server_error" });
  });
});

describe("resume keywords", () => {
  it("ignores filler and generic verbs", () => {
    const k = keywords("Clear communication. Familiarity with Google tools. Maintain functions for managers. Python, Kubernetes and PostgreSQL. Python and Kubernetes daily.");
    for (const w of ["clear", "familiarity", "google", "maintain", "functions", "managers"]) expect(k).not.toContain(w);
    expect(k).toEqual(expect.arrayContaining(["python", "kubernetes", "postgresql"]));
  });
});
