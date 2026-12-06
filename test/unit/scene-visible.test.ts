import { describe, it, expect } from "vitest";
import { isTex, visibleAt, wrapLabel } from "@/components/scene-state";
import type { Scene } from "@/lib/types";

// The stored "How Vaccines Work" scene from the bug report: t1 is in no step, a1 is in no step.
const vaccines: Scene = {
  title: "How Vaccines Work",
  elements: [
    { x: 20, y: 15, id: "t1", text: "Cause", type: "text" },
    { x: 20, y: 50, id: "b1", type: "box", label: "Harmless pathogen mimic" },
    { x: 60, y: 50, id: "c1", type: "circle", label: "Antibodies & memory cells" },
    { id: "a1", to: "c1", from: "b1", type: "arrow" },
    { x: 50, y: 85, id: "m1", tex: "Faster response", type: "math" },
  ],
  steps: [
    { show: ["b1", "c1"], caption: "a" },
    { show: ["c1", "m1"], caption: "b" },
    { show: ["m1"], caption: "c" },
  ],
};
const on = (s: Scene, k: number) => [...visibleAt(s, k)].sort();

describe("visibleAt", () => {
  it("shows step elements cumulatively, unlisted elements only at the end, arrows once both ends are on", () => {
    expect(on(vaccines, 0)).toEqual(["a1", "b1", "c1"]);
    expect(on(vaccines, 1)).toEqual(["a1", "b1", "c1", "m1"]);
    expect(on(vaccines, 2)).toEqual(["a1", "b1", "c1", "m1", "t1"]);
    expect(on(vaccines, 99)).toEqual(on(vaccines, 2));
  });
  it("hides an arrow whose endpoint is hidden, and waits for a step that lists the arrow", () => {
    const s: Scene = { ...vaccines, steps: [
      { show: ["b1", "c1"], caption: "a" }, { show: ["a1"], caption: "b" }, { show: ["m1"], hide: ["b1"], caption: "c" },
    ] };
    expect(visibleAt(s, 0).has("a1")).toBe(false);
    expect(visibleAt(s, 1).has("a1")).toBe(true);
    expect(visibleAt(s, 2).has("a1")).toBe(false);
  });
});

describe("wrapLabel / isTex", () => {
  it("wraps into the box without splitting words, shrinking when needed", () => {
    const { lines, size } = wrapLabel("Antibodies & memory cells", 14, 14, 3.7);
    expect(lines.join(" ")).toBe("Antibodies & memory cells");
    for (const l of lines) expect(l.length * size * 0.56).toBeLessThanOrEqual(14 + 1e-9);
    expect(lines.length * size * 1.15).toBeLessThanOrEqual(14);
  });
  it("treats plain words as text and TeX as math", () => {
    expect(isTex("Faster response")).toBe(false);
    expect(isTex("E = mc^2")).toBe(true);
  });
});
