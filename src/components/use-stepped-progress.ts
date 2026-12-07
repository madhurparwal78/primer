"use client";

import { useEffect, useRef, useState } from "react";

// How long a step stays on screen before the next one takes over: normal pace, catching up (3+ steps behind), and the
// quick run-out once the run is done.
export const DWELL = { step: 800, catchUp: 450, finish: 320 };

/**
 * The displayed stage walks toward the real one a single step at a time.
 * Returns the next stage to show and how long `shown` must stay first, or null when already there.
 * A target behind `shown` or outside `order` (a new run, an unknown stage) is a jump with dwell 0.
 */
export function nextStep(order: string[], shown: string, target: string): { stage: string; dwell: number } | null {
  if (shown === target) return null;
  const i = order.indexOf(shown), j = order.indexOf(target);
  if (i < 0 || j < 0 || j < i) return { stage: target, dwell: 0 };
  return { stage: order[i + 1], dwell: target === "done" ? DWELL.finish : j - i > 2 ? DWELL.catchUp : DWELL.step };
}

export function useSteppedStage(order: string[], target: string, reduced: boolean): string {
  const [shown, setShown] = useState(target);
  const since = useRef(0);
  const step = nextStep(order, shown, target);
  // Jumps and reduced motion apply straight away (state adjusted during render, no extra paint).
  if (step && (reduced || step.dwell === 0)) setShown(target);
  useEffect(() => { since.current = Date.now(); }, [shown]);
  const next = step?.stage, dwell = step?.dwell ?? 0;
  useEffect(() => {
    if (!next || reduced || dwell === 0) return;
    const t = setTimeout(() => setShown(next), Math.max(0, dwell - (Date.now() - since.current)));
    return () => clearTimeout(t);
  }, [next, dwell, reduced]);
  return shown;
}

// Counts up to `value` (ease-out); drops and reduced motion show the value immediately.
export function useCountUp(value: number, reduced: boolean, ms = 600): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (reduced || value <= start) { from.current = value; return; }
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      from.current = Math.round(start + (value - start) * (1 - (1 - k) ** 3));
      setShown(from.current);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced, ms]);
  return reduced || value < shown ? value : Math.min(shown, value);
}
