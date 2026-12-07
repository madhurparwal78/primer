import { describe, it, expect } from "vitest";
import { orderSuperblocks, parseFccSuperblock, type PageData } from "@/lib/connectors/freecodecamp";

const node = (block: string, blockLabel: string | null, slug: string) => ({ challenge: { block, blockLabel, fields: { slug } } });
const page = (...nodes: ReturnType<typeof node>[]): PageData => ({ result: { data: { allChallengeNode: { nodes } } } });
const intro = {
  "javascript-v9": { title: "JavaScript Certification", blocks: {
    "lecture-introduction-to-javascript": { title: "Introduction to JavaScript" },
    "workshop-greeting-bot": { title: "Build a Greeting Bot" },
    "lab-sentence-maker": { title: "Build a Sentence Maker" },
    "quiz-javascript-strings": { title: "JavaScript Strings Quiz" },
  } },
  "responsive-web-design": { title: "Legacy Responsive Web Design Challenges", blocks: { "basic-css": { title: "Basic CSS" } } },
};

describe("freeCodeCamp practice", () => {
  it("one practice item per workshop/lab/legacy block, linked to its first challenge; titles + path only", () => {
    const items = parseFccSuperblock("javascript-v9", page(
      node("lecture-introduction-to-javascript", "lecture", "/learn/javascript-v9/lecture-introduction-to-javascript/what-is-javascript"),
      node("workshop-greeting-bot", "workshop", "/learn/javascript-v9/workshop-greeting-bot/step-1"),
      node("workshop-greeting-bot", "workshop", "/learn/javascript-v9/workshop-greeting-bot/step-2"),
      node("lab-sentence-maker", "lab", "/learn/javascript-v9/lab-sentence-maker/build-a-sentence-maker"),
      node("quiz-javascript-strings", "quiz", "/learn/javascript-v9/quiz-javascript-strings/quiz"),
      node("untitled-block", "lab", "/learn/javascript-v9/untitled-block/x"),
    ), intro);
    expect(items.map((i) => [i.title, i.url])).toEqual([
      ["Build a Greeting Bot", "https://www.freecodecamp.org/learn/javascript-v9/workshop-greeting-bot/step-1"],
      ["Build a Sentence Maker", "https://www.freecodecamp.org/learn/javascript-v9/lab-sentence-maker/build-a-sentence-maker"],
    ]);
    expect(items[0]).toMatchObject({
      type: "practice", source: "freecodecamp", license: "BSD-3-Clause", attribution: "freeCodeCamp", curated: true,
      topicHint: "JavaScript Certification > Build a Greeting Bot",
    });
    const legacy = parseFccSuperblock("responsive-web-design", page(node("basic-css", null, "/learn/responsive-web-design/basic-css/change-the-color-of-text")), intro);
    expect(legacy.map((i) => i.title)).toEqual(["Basic CSS"]);
  });
  it("a block shared by several superblocks is indexed once; v9 first; language courses skipped", () => {
    const seen = new Set<string>();
    const p = page(node("basic-css", null, "/learn/x/basic-css/a"));
    expect(parseFccSuperblock("responsive-web-design", p, intro, seen)).toHaveLength(1);
    expect(parseFccSuperblock("responsive-web-design", p, intro, seen)).toHaveLength(0);
    expect(orderSuperblocks(["responsive-web-design", "a2-english-for-developers", "javascript-v9", "a1-professional-spanish", "dev-playground"]))
      .toEqual(["javascript-v9", "responsive-web-design"]);
  });
});
