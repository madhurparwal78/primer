import type { Scene } from "@/lib/types";

/** Plain sentences sometimes arrive as "math"; only strings with TeX syntax go through KaTeX. */
export const isTex = (s: string) => /[\\^_{}]/.test(s);

/**
 * Which elements are on screen at step k (shows and hides accumulate up to k).
 * An element that no step lists appears on the last step, so the scene ends complete. An arrow appears only when both
 * ends are on screen, plus, if a step lists it, from that step onward.
 */
export function visibleAt(scene: Pick<Scene, "elements" | "steps">, k: number): Set<string> {
  const steps = Array.isArray(scene.steps) ? scene.steps : [];
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const last = Math.max(0, steps.length - 1);
  const at = Math.min(last, Math.max(0, k));
  const listed = new Set(steps.flatMap((s) => [...(s.show ?? []), ...(s.hide ?? [])]));
  const vis = new Set<string>();
  for (let i = 0; i <= at && i < steps.length; i++) {
    (steps[i].show ?? []).forEach((id) => vis.add(id));
    (steps[i].hide ?? []).forEach((id) => vis.delete(id));
  }
  for (const e of elements) {
    if (e.type === "arrow" || listed.has(e.id)) continue;
    if (at === last) vis.add(e.id);
  }
  for (const e of elements) {
    if (e.type !== "arrow") continue;
    const ends = vis.has(e.from) && vis.has(e.to);
    if (ends && (!listed.has(e.id) || vis.has(e.id))) vis.add(e.id);
    else vis.delete(e.id);
  }
  return vis;
}

/**
 * Word-wraps a label to fit a w x h area (SVG user units): starts at `base` font size and shrinks until every word fits
 * on a line and the lines fit the height. Glyph width is approximated as 0.56em (Geist, semibold).
 */
export function wrapLabel(text: string, w: number, h: number, base: number, min = 2.2): { lines: string[]; size: number } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], size: base };
  let size = base;
  for (;;) {
    const max = Math.max(1, Math.floor(w / (size * 0.56)));
    const lines: string[] = [];
    for (const word of words) {
      const cur = lines[lines.length - 1];
      if (cur !== undefined && (cur + " " + word).length <= max) lines[lines.length - 1] = cur + " " + word;
      else lines.push(word);
    }
    const fits = words.every((x) => x.length <= max) && lines.length * size * 1.15 <= h;
    if (fits || size <= min) return { lines, size };
    size = Math.max(min, size - 0.2);
  }
}
