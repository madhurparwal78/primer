"use client";

import { useEffect, useId, useMemo, useState } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import type { Scene, SceneElement } from "@/lib/types";
import { useReducedMotion } from "./use-reduced-motion";

const STEP_MS = 2800;
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const clamp = (v: number) => Math.min(100, Math.max(0, v));

// Half extents of each element, used to trim arrows so they stop at the shape's edge.
function extent(el: SceneElement): { hw: number; hh: number; round?: number } {
  switch (el.type) {
    case "box": return { hw: num(el.w, 26) / 2, hh: num(el.h, 12) / 2 };
    case "circle": return { hw: num(el.r, 6), hh: num(el.r, 6), round: num(el.r, 6) };
    case "text": return { hw: Math.min(40, el.text.length * 0.9), hh: 3 };
    case "math": return { hw: 14, hh: 5 };
    case "bar": return { hw: 18, hh: 4 };
    default: return { hw: 0, hh: 0 };
  }
}
const center = (el: SceneElement) => ("x" in el ? { x: clamp(num(el.x, 50)), y: clamp(num(el.y, 50)) } : { x: 50, y: 50 });

function trim(dx: number, dy: number, e: { hw: number; hh: number; round?: number }) {
  const len = Math.hypot(dx, dy) || 1;
  if (e.round) return e.round + 1;
  const ux = Math.abs(dx / len), uy = Math.abs(dy / len);
  return Math.min(ux ? e.hw / ux : Infinity, uy ? e.hh / uy : Infinity) + 1.2;
}

function Tex({ tex }: { tex: string }) {
  const html = useMemo(() => {
    try { return katex.renderToString(tex, { throwOnError: false, output: "html", trust: false, strict: "ignore" }); }
    catch { return null; }
  }, [tex]);
  return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{tex}</span>;
}

/** Plays a declarative explainer scene: elements appear/hide/highlight per step, with a caption per step. */
export function SceneRenderer({ scene, compact = false }: { scene: Scene; compact?: boolean }) {
  const reduced = useReducedMotion();
  const steps = Array.isArray(scene.steps) ? scene.steps : [];
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const last = Math.max(0, steps.length - 1);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const uid = useId().replace(/:/g, "");
  const k = reduced ? last : step;

  useEffect(() => {
    if (!playing || reduced) return;
    if (step >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setStep((s) => s + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [playing, step, last, reduced]);

  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const stepped = useMemo(() => new Set(steps.flatMap((s) => s.show ?? [])), [steps]);
  const { visible, highlight } = useMemo(() => {
    const vis = new Set(elements.filter((e) => !stepped.has(e.id)).map((e) => e.id));
    for (let i = 0; i <= k && i < steps.length; i++) {
      (steps[i].show ?? []).forEach((id) => vis.add(id));
      (steps[i].hide ?? []).forEach((id) => vis.delete(id));
    }
    return { visible: vis, highlight: new Set(steps[k]?.highlight ?? []) };
  }, [elements, steps, stepped, k]);

  const cls = (id: string) => `sc-el${visible.has(id) ? " is-on" : ""}${highlight.has(id) ? " is-hi" : ""}`;
  const caption = steps[k]?.caption ?? "";

  return (
    <figure className={`scene${compact ? " scene-compact" : ""}`} data-testid="scene-renderer">
      <svg viewBox="0 0 100 100" className="scene-svg" role="img" aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-c`}>
        <title id={`${uid}-t`}>{scene.title}</title>
        <defs>
          <marker id={`${uid}-head`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" className="sc-head" />
          </marker>
        </defs>
        {elements.filter((e) => e.type === "arrow").map((e) => {
          if (e.type !== "arrow") return null;
          const a = byId.get(e.from), b = byId.get(e.to);
          if (!a || !b) return null;
          const p = center(a), q = center(b);
          const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
          const s = trim(dx, dy, extent(a)), t = trim(-dx, -dy, extent(b));
          if (s + t >= len) return null;
          const x1 = p.x + (dx / len) * s, y1 = p.y + (dy / len) * s, x2 = q.x - (dx / len) * t, y2 = q.y - (dy / len) * t;
          const on = visible.has(e.id) && visible.has(e.from) && visible.has(e.to);
          return (
            <g key={e.id} className={`${cls(e.id)}${on ? "" : " is-off"}`}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} className="sc-arrow" markerEnd={`url(#${uid}-head)`} pathLength={1} />
              {e.label && <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 1.5} className="sc-arrow-label" textAnchor="middle">{e.label}</text>}
            </g>
          );
        })}
        {elements.map((e) => {
          const { x, y } = center(e);
          const { hw, hh } = extent(e);
          switch (e.type) {
            case "box":
              return (
                <g key={e.id} className={cls(e.id)}>
                  <rect x={x - hw} y={y - hh} width={hw * 2} height={hh * 2} rx={2.2} className="sc-box" />
                  <foreignObject x={x - hw} y={y - hh} width={hw * 2} height={hh * 2}><div className="sc-label">{e.label}</div></foreignObject>
                </g>
              );
            case "circle":
              return (
                <g key={e.id} className={cls(e.id)}>
                  <circle cx={x} cy={y} r={hw} className="sc-circle" />
                  {e.label && <foreignObject x={x - hw} y={y - hh} width={hw * 2} height={hh * 2}><div className="sc-label">{e.label}</div></foreignObject>}
                </g>
              );
            case "text":
              return (
                <foreignObject key={e.id} x={x - 42} y={y - 6} width={84} height={12} className={cls(e.id)}>
                  <div className={`sc-text sc-${e.size ?? "md"}`}>{e.text}</div>
                </foreignObject>
              );
            case "math":
              return (
                <foreignObject key={e.id} x={x - 30} y={y - 7} width={60} height={14} className={cls(e.id)}>
                  <div className="sc-math"><Tex tex={e.tex} /></div>
                </foreignObject>
              );
            case "bar": {
              const v = num(e.value, 0);
              const frac = Math.min(1, Math.max(0, v > 1 ? v / 100 : v));
              return (
                <g key={e.id} className={cls(e.id)}>
                  <foreignObject x={x - 18} y={y - 7} width={36} height={4.5}><div className="sc-bar-label">{e.label}</div></foreignObject>
                  <rect x={x - 18} y={y - 2} width={36} height={4} rx={1} className="sc-bar-track" />
                  <rect x={x - 18} y={y - 2} width={36 * frac} height={4} rx={1} className="sc-bar-fill" />
                </g>
              );
            }
            default:
              return null;
          }
        })}
      </svg>

      {reduced ? (
        <ol className="scene-captions" id={`${uid}-c`}>
          {steps.map((s, i) => <li key={i}>{s.caption}</li>)}
        </ol>
      ) : (
        <>
          <figcaption className="scene-caption" aria-live="polite">{caption}</figcaption>
          <ol className="sr-only" id={`${uid}-c`}>{steps.map((s, i) => <li key={i}>{s.caption}</li>)}</ol>
          {steps.length > 1 && (
            <div className="scene-controls">
              <button className="icon-btn" onClick={() => { setPlaying(false); setStep((s) => Math.max(0, s - 1)); }} disabled={step === 0} aria-label="Previous step">
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
              <button className="icon-btn solid" data-testid="scene-play"
                onClick={() => { if (step >= last) setStep(0); setPlaying((p) => !p); }}
                aria-label={playing ? "Pause" : step >= last ? "Replay" : "Play"}>
                {playing ? <Pause size={20} aria-hidden="true" /> : step >= last ? <RotateCcw size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
              </button>
              <button className="icon-btn" data-testid="scene-next" onClick={() => { setPlaying(false); setStep((s) => Math.min(last, s + 1)); }} disabled={step >= last} aria-label="Next step">
                <ChevronRight size={20} aria-hidden="true" />
              </button>
              <div className="scene-dots" role="group" aria-label="Steps">
                {steps.map((_, i) => (
                  <button key={i} className={i === step ? "dot is-on" : i < step ? "dot is-done" : "dot"} aria-label={`Step ${i + 1} of ${steps.length}`}
                    aria-current={i === step ? "step" : undefined} onClick={() => { setPlaying(false); setStep(i); }} />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </figure>
  );
}
