import { describe, it, expect } from "vitest";
import { DWELL, nextStep } from "@/components/use-stepped-progress";

const order = ["queued", "planning", "library", "fetching", "reading", "summarizing", "saving", "done"];

// Follow nextStep from `from` to `to` the way the hook does, recording every displayed stage and its dwell.
function walk(from: string, to: string) {
  const seen: [string, number][] = [];
  let shown = from;
  for (let step = nextStep(order, shown, to); step; step = nextStep(order, shown, to)) {
    seen.push([step.stage, step.dwell]);
    shown = step.stage;
  }
  return seen;
}

describe("nextStep", () => {
  it("walks a jump from planning to summarizing one stage at a time, faster when far behind", () => {
    expect(walk("planning", "summarizing")).toEqual([
      ["library", DWELL.catchUp], ["fetching", DWELL.catchUp], ["reading", DWELL.step], ["summarizing", DWELL.step],
    ]);
  });

  it("plays the remaining steps quickly once the run is done", () => {
    expect(walk("summarizing", "done")).toEqual([["saving", DWELL.finish], ["done", DWELL.finish]]);
  });

  it("is idle at the target and jumps (no dwell) backwards or to unknown stages", () => {
    expect(nextStep(order, "reading", "reading")).toBeNull();
    expect(nextStep(order, "done", "queued")).toEqual({ stage: "queued", dwell: 0 });
    expect(nextStep(order, "reflecting", "saving")).toEqual({ stage: "saving", dwell: 0 });
  });
});
