"use client";

// A round "i" button that opens a short explanation under it. Never place one inside another popover or dialog:
// a nested auto popover closes its parent.
import { useId, useRef } from "react";
import { tipText, type TipId } from "@/lib/help";
import { placeUnder } from "@/components/popover-pos";

/** "Fit score" → "fit score"; acronyms like "AI engine" stay as written. */
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

export function InfoTip({ tip, label }: { tip: TipId; label: string }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  // Placed before it shows (estimated size, so no flash in the corner), then again once it has its real size.
  const place = (e: React.ToggleEvent<HTMLSpanElement>) => {
    if (e.newState !== "open" || !btn.current) return;
    const pop = e.currentTarget;
    placeUnder(btn.current, pop);
    // Fixed under the button, so it would drift off it on scroll: close instead.
    if (e.type === "toggle") addEventListener("scroll", () => { if (pop.matches(":popover-open")) pop.hidePopover(); }, { once: true, capture: true, passive: true });
  };
  return (
    <>
      <button ref={btn} type="button" className="info-tip" popoverTarget={id} aria-label={`About ${lower(label)}`} data-testid={`tip-${tip}`}>i</button>
      {/* Spans only, so a tip can sit inside a <p> or a heading. */}
      <span id={id} popover="auto" className="info-pop" onBeforeToggle={place} onToggle={place}>
        <strong>{label}</strong>
        <span>{tipText(tip)}</span>
        <button type="button" className="btn ghost" popoverTarget={id} popoverTargetAction="hide">Close</button>
      </span>
    </>
  );
}
