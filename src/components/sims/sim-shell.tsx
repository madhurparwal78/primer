"use client";

import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Lock, Pause, Play, RotateCcw, StepForward } from "lucide-react";
import { useReducedMotion } from "../use-reduced-motion";

type Phase = "predict" | "locked" | "running" | "paused" | "done";
export interface Guess { label: string; min: number; max: number; step?: number; unit?: string }

/**
 * Predict, then run: the learner commits a number, then the simulation plays `frames` steps (Pause/Step),
 * then compares the guess with `actual`. Changing `paramsKey` (new numbers) starts over at the prediction.
 */
export function SimShell({ title, question, guess, frames, tickMs, render, actual, summary, explain, controls, paramsKey }: {
  title: string; question: string; guess: Guess; frames: number; tickMs: number; render: (frame: number) => ReactNode;
  actual: number; summary: ReactNode; explain: string; controls: ReactNode; paramsKey: string;
}) {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<Phase>("predict");
  const [value, setValue] = useState(guess.min);
  const [frame, setFrame] = useState(0);
  const [tuning, setTuning] = useState(false);
  const gid = useId();
  const unit = guess.unit ?? "";

  // New numbers: back to a fresh prediction (keep the controls open so the learner can keep adjusting).
  useEffect(() => { setPhase("predict"); setFrame(0); setValue((v) => Math.min(guess.max, Math.max(guess.min, v))); }, [paramsKey, guess.min, guess.max]);
  useEffect(() => {
    if (phase !== "running") return;
    if (frame >= frames) { setPhase("done"); return; }
    const t = setTimeout(() => setFrame((f) => f + 1), tickMs);
    return () => clearTimeout(t);
  }, [phase, frame, frames, tickMs]);

  const run = () => {
    if (reduced) { setFrame(frames); setPhase("done"); return; }
    setFrame(0);
    setPhase("running");
  };
  const step = () => { const f = Math.min(frames, frame + 1); setFrame(f); setPhase(f >= frames ? "done" : "paused"); };
  const diff = Math.abs(value - actual);
  const close = diff <= Math.max(guess.step ?? 1, (guess.max - guess.min) * 0.05);
  const locked = phase !== "predict";

  return (
    <div className="sim" data-testid="sim-card" data-phase={phase}>
      <p className="kicker">Predict, then run</p>
      <h2 className="sim-title">{title}</h2>
      <p className="sim-q">{question}</p>

      <div className="sim-predict" data-testid="sim-predict">
        <label htmlFor={gid} className="sim-guess-label">{guess.label}</label>
        <div className="sim-guess">
          <input type="range" min={guess.min} max={guess.max} step={guess.step ?? 1} value={value} disabled={locked}
            aria-label={`${guess.label} (slider)`} onChange={(e) => setValue(Number(e.target.value))} />
          <span className="sim-guess-num">
            <NumInput id={gid} inputMode="decimal" min={guess.min} max={guess.max} step={guess.step ?? 1} value={value} disabled={locked} onChange={setValue} />
            {unit && <span aria-hidden="true">{unit}</span>}
          </span>
        </div>
        {!locked ? (
          <button type="button" className="btn primary" data-testid="sim-lock" onClick={() => setPhase("locked")}>
            <Lock size={16} aria-hidden="true" /> Lock in my guess
          </button>
        ) : (
          <p className="meta">Locked in: <strong className="sim-strong">{value}{unit}</strong></p>
        )}
      </div>

      <div className="sim-stage" aria-hidden={phase === "predict" || undefined}>{render(frame)}</div>

      {locked && phase !== "done" && (
        <div className="row sim-controls">
          {phase === "running" ? (
            <button type="button" className="btn" onClick={() => setPhase("paused")}><Pause size={16} aria-hidden="true" /> Pause</button>
          ) : (
            <button type="button" className="btn primary" data-testid="sim-run" onClick={phase === "paused" ? () => setPhase("running") : run}>
              <Play size={16} aria-hidden="true" /> {phase === "paused" ? "Resume" : "Run"}
            </button>
          )}
          <button type="button" className="btn" onClick={step} disabled={frame >= frames}><StepForward size={16} aria-hidden="true" /> Step</button>
          <span className="meta sim-progress">{frame} / {frames}</span>
        </div>
      )}

      {phase === "done" && (
        <div className={`verdict ${close ? "ok" : "bad"}`} data-testid="sim-result" aria-live="polite">
          <strong>Your guess {value}{unit} vs actual {actual}{unit}</strong>
          <p>{close ? "Close. Your intuition holds here." : `Off by ${Math.round(diff * 10) / 10}${unit === "%" ? " percentage points" : ""}.`}</p>
          <div className="sim-summary">{summary}</div>
          <p>{explain}</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => { setTuning(true); setPhase("predict"); setFrame(0); }}>
              <RotateCcw size={16} aria-hidden="true" /> Try other numbers
            </button>
          </div>
        </div>
      )}

      {tuning && <fieldset className="sim-params"><legend>Numbers</legend>{controls}</fieldset>}
    </div>
  );
}

type NumProps = { value: number; min: number; max: number; step?: number; onChange: (n: number) => void };

/** A number input that keeps the raw text while typing: applies in-range values as typed, clamps the rest when focus leaves. */
function NumInput({ value, min, max, step = 1, onChange, ...rest }: NumProps & Omit<InputHTMLAttributes<HTMLInputElement>, keyof NumProps | "type">) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input type="number" inputMode="numeric" {...rest} min={min} max={max} step={step} value={text}
      onChange={(e) => { setText(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && n >= min && n <= max) onChange(n); }}
      onBlur={() => { const n = Number(text); const c = Number.isFinite(n) && text !== "" ? Math.min(max, Math.max(min, n)) : value; onChange(c); setText(String(c)); }} />
  );
}

/** A labelled number input (see NumInput). */
export function NumField({ label, ...props }: NumProps & { label: string }) {
  return (
    <label className="field">
      <span>{label} <span className="muted">({props.min} to {props.max})</span></span>
      <NumInput {...props} />
    </label>
  );
}
