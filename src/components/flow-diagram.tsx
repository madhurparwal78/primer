"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize2, RotateCcw, X } from "lucide-react";
import { useReducedMotion } from "./use-reduced-motion";

/** Inline flowchart: numbered nodes joined by connectors; CSS draws them in order when the parent card arrives. */
export function FlowChart({ steps, label }: { steps: string[]; label: string }) {
  return (
    <ol className="flowchart" aria-label={label}>
      {steps.map((s, i) => (
        <li key={i} style={{ "--i": i } as React.CSSProperties}>
          <span className="fc-node" aria-hidden="true">{i + 1}</span>
          <span className="fc-text">{s}</span>
        </li>
      ))}
    </ol>
  );
}

/** Full-screen step-by-step player for the same steps (Visualize). */
export function FlowDialogButton({ steps, title, id }: { steps: string[]; title: string; id: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(0);
  const [playing, setPlaying] = useState(false);

  const play = () => {
    if (reduced) { setShown(steps.length); setPlaying(false); return; }
    setShown(1);
    setPlaying(true);
  };
  useEffect(() => {
    if (!playing) return;
    if (shown >= steps.length) { setPlaying(false); return; }
    const t = setTimeout(() => setShown((s) => s + 1), 1000);
    return () => clearTimeout(t);
  }, [playing, shown, steps.length]);
  const go = (d: number) => { setPlaying(false); setShown((s) => Math.min(steps.length, Math.max(1, s + d))); };
  const hid = `flow-h-${id}`;

  return (
    <>
      <button className="chip-btn" data-testid="visualize-btn" onClick={() => { ref.current?.showModal(); play(); }}>
        <Maximize2 size={16} aria-hidden="true" /> Visualize
      </button>
      <dialog ref={ref} className="sheet flow-dialog" aria-labelledby={hid} onClose={() => setPlaying(false)} data-testid="flow-dialog">
        <div className="sheet-head">
          <div>
            <p className="eyebrow">Step by step</p>
            <h2 id={hid}>{title}</h2>
          </div>
          <form method="dialog"><button className="icon-btn" aria-label="Close"><X size={20} aria-hidden="true" /></button></form>
        </div>
        <ol className="flow" data-testid="flow-steps">
          {steps.map((s, i) => (
            <li key={i} data-state={i < shown - 1 ? "shown" : i === shown - 1 ? "current" : "hidden"}>
              <span className="fc-node" aria-hidden="true">{i + 1}</span>
              <span className="fc-text">{s}</span>
            </li>
          ))}
        </ol>
        <div className="sheet-controls">
          <button className="icon-btn" onClick={() => go(-1)} disabled={shown <= 1} data-testid="flow-prev" aria-label="Previous step"><ChevronLeft size={20} aria-hidden="true" /></button>
          <span className="meta" aria-live="polite">Step {Math.max(1, shown)} of {steps.length}</span>
          <button className="icon-btn" onClick={() => go(1)} disabled={shown >= steps.length} data-testid="flow-next" aria-label="Next step"><ChevronRight size={20} aria-hidden="true" /></button>
          <button className="btn primary" onClick={play} data-testid="flow-replay"><RotateCcw size={16} aria-hidden="true" /> Replay</button>
        </div>
      </dialog>
    </>
  );
}
