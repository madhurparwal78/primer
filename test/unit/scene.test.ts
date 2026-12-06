import { describe, it, expect } from "vitest";
import { parseScene, sanitizeMermaid } from "@/lib/scene";
import { groundMarkdown, stripUrls } from "@/lib/deepdive";
import { normalizeRole, cleanObjectives, isResearchyTopic, isVisualTopic, sourceBoost } from "@/lib/rag";
import { cleanTopics } from "@/lib/research/pipeline";

const valid = {
  title: "Dot product",
  elements: [
    { id: "a", type: "box", label: "Vector a", x: 10, y: 50 },
    { id: "b", type: "box", label: "Vector b", x: 60, y: 50 },
    { id: "ab", type: "arrow", from: "a", to: "b", label: "multiply" },
    { id: "eq", type: "math", tex: "a \\cdot b = \\sum a_i b_i", x: 50, y: 80 },
  ],
  steps: [{ caption: "Two vectors", show: ["a", "b"] }, { caption: "Multiply and sum", show: ["ab", "eq"], highlight: ["eq"] }],
};

describe("parseScene", () => {
  it("accepts a valid scene", () => {
    expect(parseScene(valid)).toEqual(valid);
  });
  it("clamps coordinates into the canvas and clips long captions instead of dropping", () => {
    const s = parseScene({ ...valid, elements: [{ ...valid.elements[0], x: 140, y: -5 }, ...valid.elements.slice(1)],
      steps: [{ caption: "x ".repeat(200), show: ["a"] }] })!;
    expect(s.elements[0]).toMatchObject({ x: 100, y: 0 });
    expect(s.steps[0].caption.length).toBeLessThanOrEqual(160);
  });
  it("repairs element by element instead of dropping the whole scene (real qwen3:4b output shapes)", () => {
    // From a live qwen3:4b run: a box without label, a text without text, a bar without label, null fields.
    const repaired = parseScene({
      title: "Four strokes",
      elements: [
        { id: "crank", type: "circle", x: 50, y: 50, r: 10, size: "sm" },
        { id: "cyl", type: "box", x: 40, y: 20, w: 20, h: 10 },
        { id: "lbl", type: "text", x: 50, y: 40 },
        { id: "piston", type: "box", label: "Piston", x: 50, y: 30, w: null },
        { id: "arr", type: "arrow", from: "piston", to: "lbl" },
        { id: "arr2", type: "arrow", from: "piston", to: "crank", label: "drives" },
        { id: "piston", type: "circle", x: 1, y: 1 },
      ],
      steps: [
        { caption: "Piston starts at the top", show: ["piston", "crank", "cyl"], hide: [] },
        { caption: "Intake", show: ["lbl", "arr"] },
        { caption: "The piston drives the crank", show: ["arr2"], highlight: ["crank"] },
      ],
    })!;
    expect(repaired.elements.map((e) => e.id)).toEqual(["crank", "piston", "arr2"]); // invalid/dangling/duplicate dropped
    expect(repaired.steps).toEqual([
      { caption: "Piston starts at the top", show: ["piston", "crank"] },
      { caption: "The piston drives the crank", show: ["arr2"], highlight: ["crank"] },
    ]);
  });
  it("still null when too little survives or the shape is wrong", () => {
    expect(parseScene({ ...valid, steps: [{ caption: "c", show: ["ghost"] }] })).toBeNull(); // no step shows anything
    expect(parseScene({ ...valid, elements: [{ id: "z", type: "hexagon", x: 1, y: 1 }, valid.elements[0]] })).toBeNull(); // < 2 elements
    expect(parseScene({ ...valid, elements: "nope" })).toBeNull();
    expect(parseScene("nope")).toBeNull();
    const big = parseScene({ ...valid, elements: [...valid.elements, ...Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, type: "text", text: "t", x: 1, y: 1 }))] })!;
    expect(big.elements.length).toBeLessThanOrEqual(20);
    expect(parseScene({ ...valid, steps: Array.from({ length: 12 }, () => ({ caption: "c", show: ["a"] })) })!.steps).toHaveLength(8);
  });
});

describe("sanitizeMermaid", () => {
  it("rebuilds a safe flowchart: alnum ids, plain labels, --> edges with plain labels", () => {
    const out = sanitizeMermaid('```mermaid\ngraph TB\n  A["Start (here)"] --> B[Read `docs` <b>now</b>]\n  B -->|then "go"| C{Done?}\n  B -- maybe --> end\n  style A fill:#f9f\n```');
    expect(out).toBe([
      "flowchart TD", "  A[Start here]", "  B[Read docs now]", "  C[Done?]", "  nend[nend]",
      "  A --> B", "  B -->|then go| C", "  B -->|maybe| nend",
    ].join("\n"));
  });
  it("keeps LR, chains, and rejects non-flowcharts, no edges, or > 15 nodes", () => {
    expect(sanitizeMermaid("flowchart LR\nx-1 --> y.2 --> z")).toBe("flowchart LR\n  x1[x1]\n  y2[y2]\n  z[z]\n  x1 --> y2\n  y2 --> z");
    expect(sanitizeMermaid("sequenceDiagram\nA->>B: hi")).toBeNull();
    expect(sanitizeMermaid("flowchart TD\nA[only]")).toBeNull();
    expect(sanitizeMermaid(`flowchart TD\n${Array.from({ length: 16 }, (_, i) => `n${i} --> n${i + 1}`).join("\n")}`)).toBeNull();
    expect(sanitizeMermaid(null)).toBeNull();
  });
});

describe("deep dive markdown", () => {
  it("strips URLs but keeps link text", () => {
    expect(stripUrls("See [the docs](https://x.io/a) and https://y.io/b or <http://z.io>.")).toBe("See the docs and  or .");
  });
  it("keeps headings + grounded paragraphs, drops ungrounded ones, bad citations and empty sections", () => {
    const ctx = "Gradient descent updates weights by stepping against the gradient of the loss function.";
    const md = [
      "## Core idea", "Gradient descent steps against the gradient of the loss [1] [7].",
      "## Tangent", "Purple elephants juggle neon violins.",
      "## How", "Each update moves weights downhill on the loss surface [2].",
    ].join("\n\n");
    expect(groundMarkdown(md, ctx, 2)).toBe([
      "## Core idea", "Gradient descent steps against the gradient of the loss [1].",
      "## How", "Each update moves weights downhill on the loss surface [2].",
    ].join("\n\n"));
  });
});

describe("educator helpers", () => {
  it("normalizes roles and objectives", () => {
    expect(normalizeRole(" Visual ")).toBe("visual");
    expect(normalizeRole("diagram")).toBeNull();
    expect(cleanObjectives(["1. Explain overfitting", "- Compute a dot product", "", "42", "Compare A and B", "Apply X"]))
      .toEqual(["Explain overfitting", "Compute a dot product", "Compare A and B"]);
    expect(cleanTopics([{ name: "Vectors", objectives: ["Explain vectors"] }, { name: "Bread" }]))
      .toEqual([{ name: "Vectors", phrases: ["Vectors"], objectives: ["Explain vectors"] }, { name: "Bread", phrases: ["Bread"] }]);
  });
  it("level-aware source mix heuristics", () => {
    expect(isResearchyTopic("State of the art in protein folding")).toBe(true);
    expect(isResearchyTopic("Kneading dough")).toBe(false);
    expect(isVisualTopic("Matrix multiplication")).toBe(true);
    expect(isVisualTopic("History of Rome")).toBe(false);
    expect(sourceBoost("beginner", { source: "wikipedia", type: "article" })).toBe(0.05);
    expect(sourceBoost("beginner", { source: "hn", type: "news" })).toBe(0);
    expect(sourceBoost("advanced", { source: "wikipedia", type: "article" })).toBe(0);
  });
});
