"use client";

import { useEffect, useId, useState } from "react";
import { Check, Eye, RotateCcw, Timer } from "lucide-react";
import type { InterviewQuestion } from "@/lib/types";
import { clean } from "@/components/text";
import { categoryLabel } from "@/components/careers";

type Mark = "confident" | "practice_again";
const STAR = ["Situation", "Task", "Action", "Result"];
const STAR_RE = /^(situation|task|action|result)s?\s*[:\-–—]\s*/i;

// STAR labels come from the outline's own prefixes; a plain 4-step outline for a story question is read as S/T/A/R.
function outline(q: InterviewQuestion): { label: string | null; text: string }[] {
  const star = q.category === "behavioral" || q.category === "resume";
  return q.answerOutline.map((raw, i) => {
    const m = raw.match(STAR_RE);
    if (star && m) return { label: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), text: raw.slice(m[0].length) };
    return { label: star && q.answerOutline.length === 4 ? STAR[i] : null, text: raw };
  });
}

const markKey = (id: string) => `primer:qmark:${id}`;
const noteKey = (id: string) => `primer:practice:${id}`;
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } },
};

/** One interview question: think first (optional timer), then reveal what they look for, an outline and follow-ups. */
export function QuestionCard({ q, goalId, headingLevel = 2, titleId }: { q: InterviewQuestion; goalId: string; headingLevel?: 2 | 3; titleId?: string }) {
  const [revealed, setRevealed] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [mark, setMark] = useState<Mark | null>(null);
  const [failed, setFailed] = useState(false);
  const noteId = useId();
  const H = headingLevel === 2 ? "h2" : "h3";

  useEffect(() => {
    setNote(store.get(noteKey(q.id)));
    const m = store.get(markKey(q.id));
    if (m === "confident" || m === "practice_again") setMark(m);
  }, [q.id]);
  useEffect(() => {
    if (left === null || left <= 0) return;
    const t = setTimeout(() => setLeft((x) => (x === null ? x : x - 1)), 1000);
    return () => clearTimeout(t);
  }, [left]);

  async function rate(kind: Mark) {
    const prev = mark;
    setMark(kind);
    setFailed(false);
    store.set(markKey(q.id), kind);
    const r = await fetch("/api/interactions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goalId, questionId: q.id, kind }),
    }).catch(() => null);
    if (!r?.ok) { setMark(prev); store.set(markKey(q.id), prev ?? ""); setFailed(true); }
  }

  const steps = outline(q);
  const star = steps.some((x) => x.label);
  return (
    <div className="qcard" data-testid="question-card" data-revealed={revealed || undefined}>
      <p className="card-eyebrow">
        <span className="src">{categoryLabel(q.category)}</span>
        {q.topic && <span>{clean(q.topic)}</span>}
        <span>{q.difficulty}</span>
      </p>
      <H id={titleId} className="qcard-q">{clean(q.question)}</H>

      {!revealed ? (
        <div className="think">
          <p className="muted">Think first. Say your answer out loud or jot it below, then compare.</p>
          <div className="row">
            {left === null ? (
              <>
                <button type="button" className="btn ghost" onClick={() => setLeft(30)}><Timer size={16} aria-hidden="true" /> 30 s</button>
                <button type="button" className="btn ghost" onClick={() => setLeft(60)}><Timer size={16} aria-hidden="true" /> 60 s</button>
              </>
            ) : (
              <span className="think-timer" role="timer" aria-live={left === 0 ? "polite" : "off"} data-done={left === 0 || undefined}>
                {left > 0 ? `0:${String(left).padStart(2, "0")}` : "Time is up"}
              </span>
            )}
            <button type="button" className="btn primary" data-testid="reveal-outline" onClick={() => setRevealed(true)}>
              <Eye size={16} aria-hidden="true" /> Reveal outline
            </button>
          </div>
        </div>
      ) : (
        <div className="reveal">
          {q.lookingFor.length > 0 && (
            <section>
              <h4>What they look for</h4>
              <ul>{q.lookingFor.map((x, i) => <li key={i}>{clean(x)}</li>)}</ul>
            </section>
          )}
          {steps.length > 0 && (
            <section>
              <h4>Answer outline{star ? " (STAR)" : ""}</h4>
              <ol className={star ? "outline star" : "outline"}>
                {steps.map((x, i) => (
                  <li key={i}>{x.label && <b className="star-tag">{x.label}</b>}<span>{clean(x.text)}</span></li>
                ))}
              </ol>
            </section>
          )}
          {q.followUps.length > 0 && (
            <section>
              <h4>Follow-ups</h4>
              <ul>{q.followUps.map((x, i) => <li key={i}>{clean(x)}</li>)}</ul>
            </section>
          )}
          {q.sources.length > 0 && (
            <p className="meta">Based on: {q.sources.map((x, i) => <span key={x.url}>{i > 0 && ", "}<a href={x.url} target="_blank" rel="noopener noreferrer">{clean(x.title)}</a></span>)}</p>
          )}
        </div>
      )}

      <label className="field practice" htmlFor={noteId}>
        <span>Your practice answer</span>
        <textarea id={noteId} rows={3} value={note} placeholder="Draft it here"
          onChange={(e) => { setNote(e.target.value); store.set(noteKey(q.id), e.target.value); }} />
        <small className="meta">Saved only in this browser. Primer never sends it anywhere.</small>
      </label>

      <div className="verdict-row" role="group" aria-label="How did that go?">
        <button type="button" className="btn" data-testid="confident-btn" aria-pressed={mark === "confident"} onClick={() => rate("confident")}>
          <Check size={16} aria-hidden="true" /> Confident
        </button>
        <button type="button" className="btn" data-testid="practice-again-btn" aria-pressed={mark === "practice_again"} onClick={() => rate("practice_again")}>
          <RotateCcw size={16} aria-hidden="true" /> Practice again
        </button>
      </div>
      {failed && <p className="error" role="alert">Could not save that. Try again.</p>}
    </div>
  );
}
