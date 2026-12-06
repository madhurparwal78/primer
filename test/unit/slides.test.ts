import { describe, it, expect } from "vitest";
import { stripEmoji, clip, cleanTopicName, gateCard } from "@/lib/rag";
import { gradeSlides, slidesFromArticle } from "@/lib/deepdive";
import { parseScene } from "@/lib/scene";

describe("stripEmoji", () => {
  it("removes pictographs, ZWJ sequences, skin tones, flags, keycaps and variation selectors", () => {
    expect(stripEmoji("📂 Browse all templates")).toBe("Browse all templates");
    expect(stripEmoji("🧠 Advisor Agent")).toBe("Advisor Agent");
    expect(stripEmoji("Team 👨‍👩‍👧 ok 👍🏽 de 🇩🇪 one 1️⃣ ❤️ ✅ ⚡")).toBe("Team ok de one 1");
    expect(stripEmoji("📚 - Courses")).toBe("Courses");
  });
  it("keeps letters of every script, normal punctuation, ©®™ and arrows", () => {
    for (const s of ["Résumé 東京 مرحبا Ελληνικά — fine", "© 2024 Acme™ ®", "Input → Output ↔ both", "Plain text, no emoji."]) expect(stripEmoji(s)).toBe(s);
  });
  it("is applied by clip, topic names, cards and scenes", () => {
    expect(clip("🚀 Launch the rocket", 60)).toBe("Launch the rocket");
    expect(cleanTopicName("🧠 Neural networks")).toBe("Neural networks");
    expect(gateCard({ summary: "Vaccines 💉 train immunity.", about: "🦠 Antigens", learn: null, keyPoints: ["✨ Memory cells persist for many years afterwards"], flow: ["💉 Inject", "Train", "Remember"] }))
      .toEqual({ summary: "Vaccines train immunity.", about: "Antigens", learn: null, keyPoints: ["Memory cells persist for many years afterwards"], flow: ["Inject", "Train", "Remember"] });
    const s = parseScene({ title: "🧪 Lab", elements: [{ id: "a", type: "box", label: "🦠 Virus", x: 1, y: 1 }, { id: "b", type: "text", text: "🛡️ Antibody", x: 5, y: 5 }], steps: [{ caption: "✨ Antibodies bind", show: ["a", "b"] }] })!;
    expect([s.title, ...s.elements.map((e) => ("label" in e ? e.label : "text" in e ? e.text : "")), s.steps[0].caption]).toEqual(["Lab", "Virus", "Antibody", "Antibodies bind"]);
  });
});

describe("deep-dive slides", () => {
  const context = "Vaccines expose the immune system to a harmless antigen. B cells make antibodies. Memory cells remember the antigen for years.";
  const flow = ["Antigen is introduced", "B cells make antibodies", "Memory cells remember"];
  it("gradeSlides: clips, drops ungrounded points/slides, keeps visuals only when they can show something", () => {
    const raw = [
      { title: "Why vaccines 💉", points: ["Vaccines expose the immune system to a harmless antigen [1].", "Purple elephants juggle"], visual: "none" },
      { title: "Step one", points: ["Antigen is introduced"], visual: "flow", focus: 7 },
      { title: "Antibodies", points: ["B cells make antibodies"], visual: "scene", focus: 1 },
      { title: "Memory", points: ["Memory cells remember the antigen"], visual: null },
      { title: "Noise", points: ["Neon violins dance"] },
    ];
    expect(gradeSlides(raw, flow, false, context)).toEqual([
      { title: "Why vaccines", points: ["Vaccines expose the immune system to a harmless antigen."], visual: "none" },
      { title: "Step one", points: ["Antigen is introduced"], visual: "flow", focus: 2 },
      { title: "Antibodies", points: ["B cells make antibodies"], visual: "none" }, // no scene → none
      { title: "Memory", points: ["Memory cells remember the antigen"], visual: "none" },
    ]);
    expect(gradeSlides(raw.slice(0, 3), flow, true, context)).toBeNull(); // < 4 slides survive
    expect(gradeSlides(null, flow, true, context)).toBeNull();
  });
  it("slidesFromArticle: one slide per section (first 1-2 sentences, no citations), flow steps after How it works, max 8", () => {
    const md = [
      "## Why it matters", "Vaccines prevent serious illness in millions of people [1]. They are cheap. They also protect others.",
      "## The core idea", "The immune system learns from a harmless antigen [2].",
      "## How it works", "Cells cooperate in a few clear stages.",
      "## Key takeaways", "- Memory cells last for years and respond fast.",
    ].join("\n\n");
    const slides = slidesFromArticle(md, flow, "Vaccines");
    expect(slides.map((s) => [s.title, s.visual, s.focus])).toEqual([
      ["Why it matters", "none", undefined], ["The core idea", "none", undefined], ["How it works", "none", undefined],
      ["Step 1", "flow", 0], ["Step 2", "flow", 1], ["Step 3", "flow", 2], ["Key takeaways", "none", undefined],
    ]);
    expect(slides[0].points).toEqual(["Vaccines prevent serious illness in millions of people.", "They also protect others."]); // "They are cheap." too short
    expect(slides.every((s) => s.points.length >= 1 && s.points.length <= 3 && s.title.length <= 60 && s.points.every((p) => p.length <= 110))).toBe(true);
    expect(slidesFromArticle(md + "\n\n" + Array.from({ length: 6 }, (_, i) => `## Extra ${i}\n\nThis section has enough words here.`).join("\n\n"), flow, "V")).toHaveLength(8);
  });
  it("never empty", () => {
    expect(slidesFromArticle("Just one paragraph of text without headings.", null, "Vaccines")).toEqual([
      { title: "Vaccines", points: ["Just one paragraph of text without headings."], visual: "none" },
    ]);
  });
});
