"use client";

import { useEffect, useId, useMemo, useState } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import type { Scene, SceneElement } from "@/lib/types";
import { useReducedMotion } from "./use-reduced-motion";
import { clean } from "./text";
import { isTex, visibleAt, wrapLabel } from "./scene-state";

const STEP_MS = 3200;
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
type Node = Exclude<SceneElement, { type: "arrow" }>;
interface Box { x: number; y: number; hw: number; hh: number }

const TEXT_SIZE = { sm: 3.6, md: 4.6, lg: 6.4 } as const;
const PLAIN_MATH = 4.2;

function sizeOf(el: Node): { hw: number; hh: number } {
  switch (el.type) {
    case "box": return { hw: Math.min(30, Math.max(9, num(el.w, 30) / 2)), hh: Math.min(12, Math.max(5, num(el.h, 13) / 2)) };
    case "circle": { const r = Math.min(15, Math.max(6, num(el.r, 9))); return { hw: r, hh: r }; }
    case "text": {
      const f = el.size === "lg" ? 1.6 : el.size === "sm" ? 1.05 : 1.3;
      const hw = Math.min(46, Math.max(8, clean(el.text).length * f));
      const { lines, size } = wrapLabel(clean(el.text), hw * 2, 100, TEXT_SIZE[el.size ?? "md"]);
      return { hw, hh: Math.max(el.size === "lg" ? 6 : 4.5, lines.length * size * 0.6 + 0.6) };
    }
    case "math": {
      if (isTex(el.tex)) return { hw: Math.min(46, Math.max(10, clean(el.tex).length * 0.9)), hh: 5.5 };
      const hw = Math.min(46, Math.max(10, clean(el.tex).length * 1.2));
      return { hw, hh: Math.max(5.5, wrapLabel(clean(el.tex), hw * 2, 100, PLAIN_MATH).lines.length * PLAIN_MATH * 0.6 + 0.6) };
    }
    case "bar": return { hw: 22, hh: 5 };
  }
}

const overlaps = (a: Box, b: Box) => Math.abs(a.x - b.x) < a.hw + b.hw + 1 && Math.abs(a.y - b.y) < a.hh + b.hh + 1;

/** Keeps every element inside the canvas; if any two collide, re-lays them out on a grid in order of appearance. */
function layout(elements: SceneElement[], order: Map<string, number>): Map<string, Box> {
  const nodes = elements.filter((e): e is Node => e.type !== "arrow");
  const place = (e: Node, x: number, y: number, hw: number, hh: number): Box =>
    ({ hw, hh, x: Math.min(98 - hw, Math.max(2 + hw, x)), y: Math.min(98 - hh, Math.max(2 + hh, y)) });
  const given = new Map(nodes.map((e) => { const s = sizeOf(e); return [e.id, place(e, num(e.x, 50), num(e.y, 50), s.hw, s.hh)]; }));
  const boxes = [...given.values()];
  if (!boxes.some((a, i) => boxes.some((b, j) => j > i && overlaps(a, b)))) return given;

  const head = nodes.filter((e) => e.type === "text" && (e.size === "lg" || num(e.y, 50) < 22)).slice(0, 1);
  const rest = nodes.filter((e) => !head.includes(e)).sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  const out = new Map<string, Box>();
  const top = head.length ? 16 : 0;
  head.forEach((e) => { const s = sizeOf(e); out.set(e.id, place(e, 50, 8, Math.min(46, s.hw), s.hh)); });
  const cols = rest.length <= 3 ? Math.max(1, rest.length) : rest.length === 4 ? 2 : 3;
  const rows = Math.max(1, Math.ceil(rest.length / cols));
  const cw = 100 / cols, ch = (100 - top) / rows;
  rest.forEach((e, i) => {
    const s = sizeOf(e);
    const c = i % cols, r = Math.floor(i / cols);
    out.set(e.id, place(e, cw * (c + 0.5), top + ch * (r + 0.5), Math.min(s.hw, cw / 2 - 3), Math.min(s.hh, ch / 2 - 3)));
  });
  return out;
}

/** SVG <text> label centred on (x, y), wrapped to w x h. Plain SVG text (not foreignObject) so it paints in every engine. */
function Label({ text, x, y, w, h, base, className, fixed = false }: { text: string; x: number; y: number; w: number; h: number; base: number; className: string; fixed?: boolean }) {
  const { lines, size } = wrapLabel(clean(text), w, fixed ? 100 : h, base, fixed ? base : undefined);
  const lh = size * 1.15;
  return (
    <text className={className} x={x} y={y - ((lines.length - 1) * lh) / 2} fontSize={size} textAnchor="middle" dominantBaseline="central">
      {lines.map((l, i) => <tspan key={i} x={x} dy={i ? lh : 0}>{l}</tspan>)}
    </text>
  );
}

function trim(dx: number, dy: number, b: Box, round: boolean) {
  const len = Math.hypot(dx, dy) || 1;
  if (round) return b.hw + 1.2;
  const ux = Math.abs(dx / len), uy = Math.abs(dy / len);
  return Math.min(ux ? b.hw / ux : Infinity, uy ? b.hh / uy : Infinity) + 1.4;
}

function Tex({ tex }: { tex: string }) {
  const html = useMemo(() => {
    if (!isTex(tex)) return null;
    try { return katex.renderToString(tex, { throwOnError: false, output: "html", trust: false, strict: "ignore" }); }
    catch { return null; }
  }, [tex]);
  return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span className="sc-plain">{clean(tex)}</span>;
}

/**
 * Plays a declarative explainer scene: elements appear, hide and highlight per step with a caption per step.
 * Pass `step` to drive it from outside (slideshow); controls are then hidden.
 */
export function SceneRenderer({ scene, compact = false, step: controlled }: { scene: Scene; compact?: boolean; step?: number }) {
  const reduced = useReducedMotion();
  const steps = useMemo(() => (Array.isArray(scene.steps) ? scene.steps : []), [scene.steps]);
  const elements = useMemo(() => (Array.isArray(scene.elements) ? scene.elements : []), [scene.elements]);
  const last = Math.max(0, steps.length - 1);
  const [own, setOwn] = useState(0);
  const [playing, setPlaying] = useState(false);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const isControlled = typeof controlled === "number";
  const k = isControlled ? Math.min(last, Math.max(0, controlled)) : reduced ? last : own;

  useEffect(() => {
    if (!playing || reduced || isControlled) return;
    if (own >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setOwn((s) => s + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [playing, own, last, reduced, isControlled]);

  const order = useMemo(() => {
    const m = new Map<string, number>();
    steps.forEach((s, i) => (s.show ?? []).forEach((id) => { if (!m.has(id)) m.set(id, i); }));
    return m;
  }, [steps]);
  const boxes = useMemo(() => layout(elements, order), [elements, order]);
  const { visible, highlight } = useMemo(() => ({
    visible: visibleAt({ elements, steps }, k),
    highlight: new Set(steps[k]?.highlight ?? steps[k]?.show?.filter((id) => order.get(id) === k) ?? []),
  }), [elements, steps, order, k]);

  const cls = (id: string, extra = "") => `sc-el${extra}${visible.has(id) ? " is-on" : ""}${highlight.has(id) ? " is-hi" : ""}`;
  const caption = clean(steps[k]?.caption);

  return (
    <figure className={`scene${compact ? " scene-compact" : ""}`} data-testid="scene-renderer">
      <svg viewBox="0 0 100 100" className="scene-svg" role="img" aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-c`}>
        <title id={`${uid}-t`}>{clean(scene.title)}</title>
        <defs>
          <marker id={`${uid}-head`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" className="sc-head" />
          </marker>
        </defs>
        {elements.map((e) => {
          if (e.type !== "arrow") return null;
          const a = boxes.get(e.from), b = boxes.get(e.to);
          const ea = elements.find((x) => x.id === e.from), eb = elements.find((x) => x.id === e.to);
          if (!a || !b || !ea || !eb) return null;
          const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
          const s = trim(dx, dy, a, ea.type === "circle"), t = trim(-dx, -dy, b, eb.type === "circle");
          if (s + t >= len) return null;
          const x1 = a.x + (dx / len) * s, y1 = a.y + (dy / len) * s, x2 = b.x - (dx / len) * t, y2 = b.y - (dy / len) * t;
          const on = visible.has(e.id);
          return (
            <g key={e.id} className={`sc-el sc-arrow-g${on ? " is-on" : ""}${highlight.has(e.id) ? " is-hi" : ""}`}>
              <path d={`M${x1} ${y1}L${x2} ${y2}`} className="sc-arrow" markerEnd={`url(#${uid}-head)`} pathLength={1} />
              {e.label && <Label text={e.label} x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 3} w={32} h={6} base={3} className="sc-arrow-label" />}
            </g>
          );
        })}
        {elements.map((e) => {
          if (e.type === "arrow") return null;
          const p = boxes.get(e.id);
          if (!p) return null;
          const { x, y, hw, hh } = p;
          switch (e.type) {
            case "box":
              return <g key={e.id} className={cls(e.id, " sc-shape")}><rect x={x - hw} y={y - hh} width={hw * 2} height={hh * 2} rx={2.4} className="sc-box" /><Label text={e.label} x={x} y={y} w={hw * 2 - 2.4} h={hh * 2 - 1.6} base={3.7} className="sc-label" /></g>;
            case "circle":
              return <g key={e.id} className={cls(e.id, " sc-shape")}><circle cx={x} cy={y} r={hw} className="sc-circle" />{e.label && <Label text={e.label} x={x} y={y} w={hw * 1.55} h={hw * 1.55} base={3.7} className="sc-label" />}</g>;
            case "text":
              return <g key={e.id} className={cls(e.id, " sc-shape")}><Label text={e.text} x={x} y={y} w={hw * 2} h={hh * 2} base={TEXT_SIZE[e.size ?? "md"]} fixed className={`sc-text sc-${e.size ?? "md"}`} /></g>;
            case "math":
              return isTex(e.tex)
                ? <g key={e.id} className={cls(e.id, " sc-shape")}><foreignObject x={x - hw} y={y - hh} width={hw * 2} height={hh * 2}><div className="sc-math"><Tex tex={e.tex} /></div></foreignObject></g>
                : <g key={e.id} className={cls(e.id, " sc-shape")}><Label text={e.tex} x={x} y={y} w={hw * 2} h={hh * 2} base={PLAIN_MATH} fixed className="sc-text sc-plain" /></g>;
            case "bar": {
              const v = num(e.value, 0);
              const frac = Math.min(1, Math.max(0, v > 1 ? v / 100 : v));
              return (
                <g key={e.id} className={cls(e.id, " sc-shape")}>
                  <text x={x - hw} y={y - 1.2} fontSize={3.2} className="sc-bar-label">{clean(e.label)}</text>
                  <rect x={x - hw} y={y + 0.5} width={hw * 2} height={3.5} rx={1.5} className="sc-bar-track" />
                  <rect x={x - hw} y={y + 0.5} width={hw * 2 * frac} height={3.5} rx={1.5} className="sc-bar-fill" />
                </g>
              );
            }
          }
        })}
      </svg>

      {reduced && !isControlled ? (
        <ol className="scene-captions" id={`${uid}-c`}>{steps.map((s, i) => <li key={i}>{clean(s.caption)}</li>)}</ol>
      ) : (
        <>
          {!isControlled && <figcaption className="scene-caption" aria-live="polite" key={k}>{caption}</figcaption>}
          <ol className="sr-only" id={`${uid}-c`}>{steps.map((s, i) => <li key={i}>{clean(s.caption)}</li>)}</ol>
          {!isControlled && steps.length > 1 && (
            <div className="scene-controls">
              <button className="icon-btn" onClick={() => { setPlaying(false); setOwn((s) => Math.max(0, s - 1)); }} disabled={own === 0} aria-label="Previous step">
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
              <button className="icon-btn solid" data-testid="scene-play"
                onClick={() => { if (own >= last) setOwn(0); setPlaying((p) => !p); }}
                aria-label={playing ? "Pause" : own >= last ? "Replay" : "Play"}>
                {playing ? <Pause size={20} aria-hidden="true" /> : own >= last ? <RotateCcw size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
              </button>
              <button className="icon-btn" data-testid="scene-next" onClick={() => { setPlaying(false); setOwn((s) => Math.min(last, s + 1)); }} disabled={own >= last} aria-label="Next step">
                <ChevronRight size={20} aria-hidden="true" />
              </button>
              <div className="scene-dots" role="group" aria-label="Steps">
                {steps.map((_, i) => (
                  <button key={i} className={i === own ? "dot is-on" : i < own ? "dot is-done" : "dot"} aria-label={`Step ${i + 1} of ${steps.length}`}
                    aria-current={i === own ? "step" : undefined} onClick={() => { setPlaying(false); setOwn(i); }} />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </figure>
  );
}
