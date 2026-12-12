"use client";

import { QaThrow } from "@/components/error-view";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, Check, ChevronLeft, ChevronRight, Flag, Loader2, RotateCcw, Sparkles, Timer, X } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError, plural } from "@/components/format";
import { ProgressRing } from "@/components/progress-ring";
import { clean } from "@/components/text";
import { readAttempt, clock, type Attempt, type SelfRating, type TQ } from "@/components/tests";
import { PageGuide } from "@/components/page-guide";

type Kind = "mixed" | "topic" | "interview" | "aptitude";
const KINDS: { value: Kind; label: string; note: string }[] = [
  { value: "mixed", label: "Mixed", note: "Multiple choice and interview questions" },
  { value: "topic", label: "Topic quiz", note: "Multiple choice from your cards" },
  { value: "interview", label: "Interview", note: "Write your answer, then rate it against an outline" },
  { value: "aptitude", label: "Aptitude", note: "Quant and logical reasoning, like online assessments" },
];
const TIMES = [5, 10, 15, 20, 30, 45, 60];
const RATE: { value: SelfRating; label: string }[] = [{ value: "got_it", label: "Got it" }, { value: "partly", label: "Partly" }, { value: "missed", label: "Missed" }];
type Ans = { choiceIndex?: number; text?: string; selfRating?: SelfRating };
type Answers = Record<string, Ans>;
const store = (id: string) => `primer-test-${id}`;

export default function TestPage() {
  const { id } = useParams<{ id: string }>();
  const [goalTitle, setGoalTitle] = useState("");
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    fetch(`/api/goals/${id}`).then((r) => (r.ok ? r.json() : null)).then((d: { goal?: { title?: string } } | null) => setGoalTitle(d?.goal?.title ?? "")).catch(() => {});
    const a = new URLSearchParams(location.search).get("attempt");
    if (!a) { setLoading(false); return; }
    fetch(`/api/tests/${encodeURIComponent(a)}`).then((r) => (r.ok ? r.json() : null)).then((d) => setAttempt(readAttempt(d))).catch(() => {}).finally(() => setLoading(false));
  }, [id]);

  const open = (a: Attempt | null) => {
    setAttempt(a);
    history.replaceState(null, "", a ? `/goals/${id}/test?attempt=${a.id}` : `/goals/${id}/test`);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="test-page">
      <QaThrow />
      <title>{`Test${goalTitle ? ` · ${clean(goalTitle)}` : ""} · Primer`}</title>
      <Link href={`/goals/${id}`} className="back-link"><ArrowLeft size={16} aria-hidden="true" /> {goalTitle ? clean(goalTitle) : "Goal"}</Link>
      {loading ? <div className="skeleton list-skel" aria-busy="true" />
        : !attempt ? <Setup goalId={id} onStart={(a) => { setAuto(false); open(a); }} />
        : attempt.submittedAt ? <Results key={attempt.id + (attempt.submittedAt ?? "")} a={attempt} auto={auto} onUpdate={setAttempt} onRetake={() => open(null)} />
        : <Exam key={attempt.id} a={attempt} onDone={(a, wasAuto) => { setAuto(wasAuto); open(a); }} />}
    </div>
  );
}

function Setup({ goalId, onStart }: { goalId: string; onStart: (a: Attempt) => void }) {
  const [kind, setKind] = useState<Kind>("mixed");
  const [count, setCount] = useState(10);
  const [minutes, setMinutes] = useState(10);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [short, setShort] = useState<number | null>(null);
  const [gen, setGen] = useState<"" | "working" | "done" | "slow" | "failed">("");
  const [added, setAdded] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  async function start(n = count) {
    setBusy(true); setMsg(""); setShort(null);
    const { ok, status, data } = await send<{ code?: string; available?: number }>("/api/tests", "POST", { goalId, kind, count: n, durationMin: minutes });
    setBusy(false);
    const a = ok ? readAttempt(data) : null;
    if (a) { onStart(a); return; }
    if (status === 422 && data.code === "not_enough_questions") { setShort(Math.max(0, Number(data.available) || 0)); return; }
    setMsg(friendlyError(data.error, status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start the test."));
  }

  // Writes more multiple-choice questions, then polls the job until the job reports back (or 3 minutes pass).
  async function generate() {
    setGen("working"); setMsg("");
    const { ok, status, data } = await send<{ id?: string }>(`/api/goals/${goalId}/questions/generate`, "POST", {});
    if (!ok) {
      setGen("failed");
      setMsg(status === 429 ? friendlyError(data.error, "You have generated questions too many times today. Try again tomorrow.")
        : status >= 500 || status === 0 ? "Something went wrong on our side while writing questions. Try again in a few minutes."
        : friendlyError(data.error, "Could not start writing questions."));
      return;
    }
    const until = Date.now() + 180_000;
    const tick = async () => {
      if (!alive.current) return;
      const g = await fetch(`/api/goals/${goalId}/questions/generate`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { id?: string; status?: string; added?: number; error?: string } | null;
      if (!alive.current) return;
      const mine = !data.id || !g?.id || g.id === data.id;
      if (mine && g?.status === "ready") { setAdded(Number(g.added) || 0); setGen(Number(g.added) > 0 ? "done" : "failed"); if (Number(g.added) > 0) setShort(null); else setMsg("No new questions could be written from this goal's material. Research the goal further, then try again."); return; }
      if (mine && g?.status === "failed") { setGen("failed"); setMsg(friendlyError(g.error, "Could not write more questions. Try again later.")); return; }
      if (Date.now() > until) { setGen("slow"); return; }
      setTimeout(tick, 4000);
    };
    setTimeout(tick, 4000);
  }

  return (
    <section className="panel test-setup" aria-labelledby="setup-h">
      <h1 id="setup-h" className="page-title">Take a test</h1>
      <p className="lede">One question at a time against the clock. You see answers and explanations when you finish.</p>
      <PageGuide page="test" />
      <fieldset className="test-kinds">
        <legend>Questions</legend>
        {KINDS.map((k) => (
          <label key={k.value} className="test-kind" data-on={kind === k.value || undefined}>
            <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} />
            <span><strong>{k.label}</strong><small>{k.note}</small></span>
          </label>
        ))}
      </fieldset>
      <div className="grid-2">
        <label className="field"><span>Number of questions: <output>{count}</output></span>
          <input type="range" min={5} max={30} step={1} value={count} onChange={(e) => setCount(Number(e.target.value))} data-testid="test-count" />
        </label>
        <label className="field"><span>Time limit</span>
          <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} data-testid="test-minutes">
            {TIMES.map((t) => <option key={t} value={t}>{t} minutes</option>)}
          </select>
        </label>
      </div>
      <button type="button" className="btn primary lg" data-testid="test-start" disabled={busy} onClick={() => start()}>
        {busy ? <><Loader2 size={18} className="spin" aria-hidden="true" /> Starting…</> : "Start test"}
      </button>
      {msg && <p className="error" role="alert">{msg}</p>}
      {short !== null && (
        <div className="notice test-short" role="status" data-testid="test-short">
          <p>{short === 0 ? "This goal has no questions of that kind yet." : `This goal has only ${plural(short, "question")} of that kind.`}</p>
          <div className="row">
            {short >= 5 && <button type="button" className="btn" onClick={() => { setCount(short); start(short); }}>Use {short}</button>}
            <button type="button" className="btn primary" data-testid="test-generate" disabled={gen === "working"} onClick={generate}>
              {gen === "working" ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Writing questions…</> : <><Sparkles size={16} aria-hidden="true" /> Generate more questions</>}
            </button>
          </div>
        </div>
      )}
      {gen === "done" && (
        <div className="notice test-short" role="status" data-testid="test-gen-done">
          <p>{added ? `${plural(added, "new question")} added.` : "New questions are ready."}</p>
          <button type="button" className="btn primary" disabled={busy} onClick={() => { setGen(""); start(); }}>Start test</button>
        </div>
      )}
      {gen === "slow" && <p className="meta" role="status">Still writing. Try starting again in a minute.</p>}
      {gen === "failed" && !msg && <p className="error" role="alert">Could not write more questions. Try again later.</p>}
    </section>
  );
}

function Exam({ a, onDone }: { a: Attempt; onDone: (a: Attempt, auto: boolean) => void }) {
  const [answers, setAnswers] = useState<Answers>(() => { try { return JSON.parse(localStorage.getItem(store(a.id)) ?? "{}") as Answers; } catch { return {}; } });
  const [flags, setFlags] = useState<string[]>([]);
  const [i, setI] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const sent = useRef(false);
  const qs = a.questions;
  const q = qs[i];
  const deadline = Date.parse(a.startedAt) + a.durationSec * 1000;
  const left = Number.isFinite(deadline) && a.durationSec > 0 ? (deadline - now) / 1000 : Infinity;

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { try { localStorage.setItem(store(a.id), JSON.stringify(answers)); } catch { /* private mode */ } }, [a.id, answers]);

  const submit = useCallback(async (auto: boolean) => {
    if (sent.current) return;
    sent.current = true;
    setBusy(true); setMsg("");
    const body = { answers: qs.map((x) => ({ questionId: x.id, ...(answers[x.id]?.choiceIndex !== undefined ? { choiceIndex: answers[x.id].choiceIndex } : {}) })) };
    const { ok, data } = await send(`/api/tests/${a.id}/submit`, "POST", body);
    const r = ok ? readAttempt(data) : null;
    if (r) {
      // Open answers stay on this device; the results screen shows them next to the outline.
      r.questions = r.questions.map((x) => ({ ...x, choiceIndex: x.choiceIndex ?? answers[x.id]?.choiceIndex ?? null }));
      onDone({ ...r, submittedAt: r.submittedAt ?? new Date().toISOString() }, auto);
      return;
    }
    sent.current = false;
    setBusy(false);
    setMsg(friendlyError(data.error, "Could not submit. Your answers are kept; try again."));
  }, [a.id, answers, qs, onDone]);

  useEffect(() => { if (left <= 0) submit(true); }, [left, submit]);

  if (!q) return <p className="muted">This test has no questions.</p>;
  const set = (patch: Ans) => setAnswers((x) => ({ ...x, [q.id]: { ...x[q.id], ...patch } }));
  const answered = (x: TQ) => (x.kind === "mcq" ? answers[x.id]?.choiceIndex !== undefined : !!answers[x.id]?.text?.trim());
  const unanswered = qs.filter((x) => !answered(x)).length;
  const flagged = flags.includes(q.id);
  const warn = left <= 60;

  return (
    <section className="exam" aria-labelledby="q-h">
      <div className="exam-bar">
        <span className="meta">Question {i + 1} of {qs.length}</span>
        {left !== Infinity && (
          <span className="exam-timer" data-testid="test-timer" data-warn={warn || undefined} role="timer" aria-label={`Time left ${clock(left)}`}>
            {warn ? <AlertTriangle size={16} aria-hidden="true" /> : <Timer size={16} aria-hidden="true" />} {clock(left)}
          </span>
        )}
      </div>
      <p className="sr-only" aria-live="assertive">{warn && left > 0 ? "One minute left. The test submits itself when time runs out." : ""}</p>
      {warn && left > 0 && <p className="exam-warn" data-testid="test-warn">Under a minute left. Your answers submit automatically at 0:00.</p>}

      <div className="exam-q">
        {q.topic && <span className="pill">{clean(q.topic)}</span>}
        <h1 id="q-h" className="exam-prompt">{clean(q.prompt)}</h1>
        {q.kind === "mcq" ? (
          <div className="exam-choices" role="radiogroup" aria-labelledby="q-h">
            {q.choices.map((c, k) => (
              <button key={k} type="button" role="radio" aria-checked={answers[q.id]?.choiceIndex === k} className="exam-choice" data-testid={`test-choice-${k}`}
                onClick={() => set({ choiceIndex: k })}>
                <span className="exam-letter" aria-hidden="true">{String.fromCharCode(65 + k)}</span>{clean(c)}
              </button>
            ))}
          </div>
        ) : (
          <label className="field"><span>Your answer <span className="muted">(stays on this device; you compare it with an outline after submitting)</span></span>
            <textarea rows={7} maxLength={5000} value={answers[q.id]?.text ?? ""} onChange={(e) => set({ text: e.target.value })} data-testid="test-open" />
          </label>
        )}
      </div>

      <div className="exam-nav">
        <button type="button" className="btn" disabled={i === 0} onClick={() => setI(i - 1)}><ChevronLeft size={18} aria-hidden="true" /> Previous</button>
        <button type="button" className="btn ghost" aria-pressed={flagged} data-testid="test-flag" onClick={() => setFlags((f) => (flagged ? f.filter((x) => x !== q.id) : [...f, q.id]))}>
          <Flag size={16} aria-hidden="true" /> {flagged ? "Flagged" : "Flag for review"}
        </button>
        {i < qs.length - 1
          ? <button type="button" className="btn primary" data-testid="test-next" onClick={() => setI(i + 1)}>Next <ChevronRight size={18} aria-hidden="true" /></button>
          : <button type="button" className="btn primary" data-testid="test-submit" disabled={busy} onClick={() => (unanswered || flags.length ? setConfirm(true) : submit(false))}>Submit</button>}
      </div>

      <nav className="qmap" aria-label="Question map">
        <ol>
          {qs.map((x, k) => {
            const st = [answered(x) ? "answered" : "not answered", flags.includes(x.id) ? "flagged" : ""].filter(Boolean).join(", ");
            return (
              <li key={x.id}>
                <button type="button" aria-current={k === i ? "step" : undefined} data-answered={answered(x) || undefined} data-flagged={flags.includes(x.id) || undefined}
                  aria-label={`Question ${k + 1}, ${st}`} onClick={() => setI(k)}>{k + 1}{flags.includes(x.id) && <Flag size={10} aria-hidden="true" />}</button>
              </li>
            );
          })}
        </ol>
        {i < qs.length - 1 && <button type="button" className="btn ghost" data-testid="test-submit-early" disabled={busy} onClick={() => setConfirm(true)}>Submit test</button>}
      </nav>

      {confirm && (
        <div className="notice exam-confirm" role="alertdialog" aria-labelledby="confirm-h">
          <p id="confirm-h">{[unanswered ? `${plural(unanswered, "question")} unanswered` : "", flags.length ? `${flags.length} flagged` : ""].filter(Boolean).join(", ") || "All answered"}. Submit now?</p>
          <div className="row">
            <button type="button" className="btn primary" data-testid="test-confirm" disabled={busy} onClick={() => submit(false)}>{busy ? "Submitting…" : "Submit"}</button>
            <button type="button" className="btn ghost" onClick={() => setConfirm(false)}>Keep going</button>
          </div>
        </div>
      )}
      {busy && !confirm && <p className="meta" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> Submitting…</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
    </section>
  );
}

function Results({ a, auto, onUpdate, onRetake }: { a: Attempt; auto: boolean; onUpdate: (a: Attempt) => void; onRetake: () => void }) {
  const local = (() => { try { return JSON.parse(localStorage.getItem(store(a.id)) ?? "{}") as Answers; } catch { return {}; } })();
  const [rates, setRates] = useState<Record<string, SelfRating>>(() => {
    let saved: Record<string, SelfRating> = {};
    try { saved = JSON.parse(localStorage.getItem(`${store(a.id)}-rates`) ?? "{}"); } catch { /* none */ }
    return { ...saved, ...Object.fromEntries(a.questions.filter((q) => q.selfRating).map((q) => [q.id, q.selfRating as SelfRating])) };
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const open = a.questions.filter((q) => q.kind === "open");
  const pending = open.some((q) => !q.selfRating);
  const weak = a.perTopic.filter((t) => t.pct < 70).sort((x, y) => x.pct - y.pct);

  async function saveRatings() {
    setBusy(true); setMsg("");
    const body = { answers: a.questions.map((q) => ({ questionId: q.id, ...(q.choiceIndex !== null ? { choiceIndex: q.choiceIndex } : {}), ...(rates[q.id] ? { selfRating: rates[q.id] } : {}) })) };
    const { ok, status, data } = await send(`/api/tests/${a.id}/submit`, "POST", body);
    setBusy(false);
    const r = ok ? readAttempt(data) : null;
    if (!r) {
      // The API grades a test once; a second submit answers 409. Keep the ratings here so they are not lost.
      try { localStorage.setItem(`${store(a.id)}-rates`, JSON.stringify(rates)); } catch { /* private mode */ }
      setMsg(status === 409 ? "This test was already graded, so your ratings are kept on this device only. Rate open answers before the score counts them next time." : friendlyError(data.error, "Could not save your ratings."));
      return;
    }
    onUpdate({ ...r, submittedAt: r.submittedAt ?? a.submittedAt, questions: r.questions.map((q) => ({ ...q, selfRating: q.selfRating ?? rates[q.id] ?? null, choiceIndex: q.choiceIndex ?? a.questions.find((x) => x.id === q.id)?.choiceIndex ?? null })) });
  }

  return (
    <div className="results">
      <section className="results-hero" aria-labelledby="res-h">
        <div data-testid="test-score" data-pending={pending || undefined}>
          {pending ? <a className="btn primary" href="#review-h">Rate answers</a> : <ProgressRing value={(a.score ?? 0) / 100} size={120} label="Score" />}
        </div>
        <div>
          <h1 id="res-h" className="page-title">{pending ? "Rate your answers to see your score" : a.score === null ? "Submitted" : a.score >= 80 ? "Strong result" : a.score >= 50 ? "Getting there" : "Worth another pass"}</h1>
          <p className="meta">{plural(a.questions.length, "question")}{pending ? ` · ${plural(open.filter((q) => !q.selfRating).length, "open answer")} to rate below` : ""}</p>
          {(auto || a.overtime) && <p className="exam-warn" role="status" data-testid="test-overtime">{auto ? "Time ran out, so the test was submitted automatically." : "Submitted after the time limit; marked as overtime."}</p>}
        </div>
      </section>

      {a.perTopic.length > 0 && (
        <section aria-labelledby="topics-h">
          <h2 id="topics-h" className="section-title">By topic</h2>
          <ul className="topic-bars">
            {a.perTopic.map((t) => (
              <li key={t.topic} style={{ "--m": t.pct / 100 } as React.CSSProperties}>
                <span className="topic-name">{clean(t.topic)}</span><span className="meta">{t.label}</span>
                <span className="skill-bar" aria-hidden="true"><i /></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="row results-actions">
        {weak.length > 0 && <Link className="btn primary" href={`/goals/${a.goalId}/feed?topic=${encodeURIComponent(weak[0].topic)}`} data-testid="test-practice-weak">Practice weak topics</Link>}
        <button type="button" className="btn" data-testid="test-retake" onClick={onRetake}><RotateCcw size={16} aria-hidden="true" /> Retake</button>
      </div>
      {weak.length > 1 && (
        <div className="weak-more"><span className="meta">Also weak:</span>{weak.slice(1, 5).map((t) => <Link key={t.topic} className="chip" href={`/goals/${a.goalId}/feed?topic=${encodeURIComponent(t.topic)}`}>{clean(t.topic)}</Link>)}</div>
      )}

      <section aria-labelledby="review-h">
        <h2 id="review-h" className="section-title">Review</h2>
        <ol className="review-list">
          {a.questions.map((q, k) => {
            const right = q.kind === "mcq" ? (q.correct ?? (q.answerIndex !== null && q.choiceIndex === q.answerIndex)) : null;
            return (
              <li key={q.id} className="review-item" data-result={right === null ? "open" : right ? "right" : "wrong"}>
                <p className="review-q"><span className="meta">{k + 1}.</span> {clean(q.prompt)}</p>
                {q.kind === "mcq" ? (
                  <>
                    <p className="review-verdict">{right ? <><Check size={16} aria-hidden="true" /> Correct</> : <><X size={16} aria-hidden="true" /> {q.choiceIndex === null ? "Not answered" : `You chose: ${clean(q.choices[q.choiceIndex] ?? "")}`}</>}</p>
                    {q.answerIndex !== null && !right && <p><strong>Answer:</strong> {clean(q.choices[q.answerIndex])}</p>}
                    {q.explanation && <p className="muted">{clean(q.explanation)}</p>}
                  </>
                ) : (
                  <>
                    {local[q.id]?.text?.trim() && <blockquote className="review-mine">{local[q.id].text}</blockquote>}
                    {q.outline.length > 0 && <><p><strong>A strong answer covers:</strong></p><ul className="review-outline">{q.outline.map((o) => <li key={o}>{clean(o)}</li>)}</ul></>}
                    <div className="rate" role="group" aria-label={`Rate your answer to question ${k + 1}`}>
                      {RATE.map((r) => <button key={r.value} type="button" className="chip" aria-pressed={rates[q.id] === r.value} onClick={() => setRates((x) => ({ ...x, [q.id]: r.value }))}>{r.label}</button>)}
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ol>
        {open.length > 0 && (
          <div className="row">
            <button type="button" className="btn primary" data-testid="test-save-ratings" disabled={busy || open.some((q) => !rates[q.id])} onClick={saveRatings}>
              {busy ? "Saving…" : "Save ratings"}
            </button>
            {open.some((q) => !rates[q.id]) && <span className="meta">Rate every open answer to include it in your score.</span>}
          </div>
        )}
        {msg && <p className="error" role="alert">{msg}</p>}
      </section>
    </div>
  );
}
