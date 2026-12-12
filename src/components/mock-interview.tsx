"use client";

// Text mock interview: pick a round, answer one question at a time, read the rubric, answer the follow-up, move on.
// Scoring runs on the worker, so every answer is a 202 followed by polling GET /api/mocks/[id].
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2, RotateCcw, Timer } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { when } from "@/components/dashboard";
import { RubricCard, readRubric, type Rubric } from "@/components/mock-rubric";
import { InfoTip } from "@/components/info-tip";
import { PageGuide } from "@/components/page-guide";

const ROUNDS = [
  { value: "behavioral", label: "Behavioral" }, { value: "technical", label: "Technical" }, { value: "system_design", label: "System design" },
  { value: "hr", label: "HR" }, { value: "product", label: "Product sense" }, { value: "sales", label: "Sales role play" }, { value: "case", label: "Case" },
] as const;
type Round = (typeof ROUNDS)[number]["value"];
const roundLabel = (r: string) => ROUNDS.find((x) => x.value === r)?.label ?? r;
type Turn = { question: string; answer: string | null; score: Rubric | null; followUp: string | null; followUpAnswer: string | null; followUpScore: Rubric | null; scoring: boolean };
type Session = { id: string; goalId: string | null; applicationId: string | null; roundType: string; status: "active" | "done"; turns: Turn[]; overall: Rubric | null; createdAt: string };

const s = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const sn = (x: unknown) => (typeof x === "string" && x ? x : null);
function readSession(v: unknown): Session | null {
  const o0 = obj(v), o = o0.session ? obj(o0.session) : o0;
  if (!s(o.id)) return null;
  const d = o.dimensions;
  return {
    id: s(o.id), goalId: sn(o.goalId), applicationId: sn(o.applicationId), roundType: s(o.roundType), status: o.status === "done" ? "done" : "active", createdAt: s(o.createdAt), overall: readRubric(o.overall, d),
    turns: (Array.isArray(o.turns) ? o.turns : []).map(obj).filter((t) => s(t.question)).map((t) => ({
      question: s(t.question), answer: sn(t.answer), score: readRubric(t.score, d), followUp: sn(t.followUp), followUpAnswer: sn(t.followUpAnswer), followUpScore: readRubric(t.followUpScore, d), scoring: t.scoring === true,
    })),
  };
}
// GET /api/mocks returns summaries ({ mocks: [{ id, roundType, total, createdAt }] }); full sessions are read the same way.
type Summary = { id: string; roundType: string; total: number | null; createdAt: string; questions: number | null };
function readSummary(v: unknown): Summary | null {
  const o = obj(v);
  if (!s(o.id)) return null;
  const total = typeof o.total === "number" ? o.total : typeof obj(o.overall).total === "number" ? (obj(o.overall).total as number) : null;
  return { id: s(o.id), roundType: s(o.roundType), total, createdAt: s(o.createdAt), questions: Array.isArray(o.turns) ? o.turns.length : null };
}
const minQuestions = (r: string) => (r === "system_design" ? 2 : 3);
const turnDone = (t: Turn) => !!t.score && (!t.followUp || !!t.followUpScore);
const getSession = (id: string) => fetch(`/api/mocks/${id}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then(readSession);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function MockInterview() {
  const [ctx, setCtx] = useState<{ goalId: string | null; applicationId: string | null } | null>(null);
  const [round, setRound] = useState<Round>("behavioral");
  const [count, setCount] = useState(4);
  const [timer, setTimer] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [history, setHistory] = useState<Summary[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const r = ROUNDS.find((x) => x.value === p.get("round"));
    if (r) setRound(r.value);
    setCtx({ goalId: p.get("goalId"), applicationId: p.get("applicationId") });
    const id = p.get("session");
    if (id) getSession(id).then(setSession).catch(() => setMsg("Could not open that mock."));
  }, []);
  const loadHistory = useCallback(() => {
    if (!ctx) return;
    fetch(`/api/mocks${ctx.goalId ? `?goalId=${encodeURIComponent(ctx.goalId)}` : ""}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: unknown) => { const o = obj(x); setHistory((Array.isArray(x) ? x : Array.isArray(o.mocks) ? o.mocks : Array.isArray(o.sessions) ? o.sessions : []).map(readSummary).filter((v): v is Summary => !!v)); })
      .catch(() => setHistory([]));
  }, [ctx]);
  useEffect(loadHistory, [loadHistory]);
  useEffect(() => { if (count < minQuestions(round)) setCount(minQuestions(round)); }, [round, count]);
  const open = (x: Session | null) => {
    setSession(x);
    const p = new URLSearchParams(location.search);
    if (x) p.set("session", x.id); else p.delete("session");
    window.history.replaceState(null, "", `/mock${p.size ? `?${p}` : ""}`);
    window.scrollTo({ top: 0 });
  };

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setMsg(""); setBusy(true);
    const r = await send("/api/mocks", "POST", { roundType: round, questions: count, ...(ctx?.goalId ? { goalId: ctx.goalId } : {}), ...(ctx?.applicationId ? { applicationId: ctx.applicationId } : {}) });
    setBusy(false);
    const x = r.ok ? readSession(r.data) : null;
    if (!x) { setMsg(friendlyError(r.data.error, r.status === 429 ? "You have reached today's limit for mocks. Try again tomorrow." : "Could not start the mock.")); return; }
    open(x);
  }

  if (session) return <Run key={session.id} initial={session} timer={timer} history={history} onDone={loadHistory} onExit={() => { open(null); loadHistory(); }} />;

  return (
    <div className="mock">
      <div>
        <h1 className="page-title">Mock interview</h1>
        <p className="lede">Answer in writing, one question at a time. Each answer gets a rubric score and one follow-up question.</p>
        <p className="meta">Each skill is scored 0-5 (0 = not attempted) and the answer gets a total out of 100.<InfoTip tip="mock.scoreScale" label="Score scale" /></p>
        <PageGuide page="mock" />
      </div>
      <form className="panel mock-setup" onSubmit={start}>
        <fieldset>
          <legend>Round</legend>
          <div className="chips">
            {ROUNDS.map((r) => <button key={r.value} type="button" className="chip" aria-pressed={round === r.value} onClick={() => setRound(r.value)}>{r.label}</button>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>Questions</legend>
          <div className="chips">
            {[2, 3, 4, 5, 6].filter((n) => n >= minQuestions(round)).map((n) => <button key={n} type="button" className="chip mock-count" aria-pressed={count === n} aria-label={`${n} questions`} onClick={() => setCount(n)}>{n}</button>)}
          </div>
        </fieldset>
        <label className="mock-check"><input type="checkbox" checked={timer} onChange={(e) => setTimer(e.target.checked)} /> Show a 2-minute timer per answer</label>
        {(ctx?.goalId || ctx?.applicationId) && <p className="meta">Questions are written for {ctx.applicationId ? "this application" : "this interview goal"}.</p>}
        {msg && <p className="error" role="alert">{msg}</p>}
        <button type="submit" className="btn primary lg" data-testid="mock-start" disabled={busy || !ctx}>
          {busy ? <><Loader2 size={18} className="spin" aria-hidden="true" /> Writing questions…</> : <>Start mock <ChevronRight size={18} aria-hidden="true" /></>}
        </button>
      </form>
      <History items={history} onOpen={(id) => getSession(id).then((v) => v && open(v)).catch(() => setMsg("Could not open that mock."))} />
    </div>
  );
}

function Run({ initial, timer, history, onDone, onExit }: { initial: Session; timer: boolean; history: Summary[] | null; onDone: () => void; onExit: () => void }) {
  const [x, setX] = useState(initial);
  const first = x.turns.findIndex((t) => !turnDone(t));
  const [idx, setIdx] = useState(first < 0 ? Math.max(0, x.turns.length - 1) : first);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [finishing, setFinishing] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Poll until `ready` holds; a session that stops scoring without a result counts as a failed attempt.
  const pollUntil = useCallback(async (ready: (v: Session) => boolean, failed: (v: Session) => boolean) => {
    for (let i = 0; i < 90 && alive.current; i++) {
      await sleep(i === 0 ? 1200 : 2000);
      const v = await getSession(x.id).catch(() => null);
      if (!alive.current) return;
      if (!v) continue;
      setX(v);
      if (ready(v)) return true;
      if (i > 0 && failed(v)) return false;
    }
    return false;
  }, [x.id]);
  // Resuming a session that was mid-score.
  useEffect(() => { if (x.turns.some((t) => t.scoring)) pollUntil((v) => !v.turns.some((t) => t.scoring), () => false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const t = x.turns[idx];
  const followUp = !!t?.score && !!t.followUp && !t.followUpScore;
  const last = idx === x.turns.length - 1;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const answer = text.trim();
    if (!answer) { setErr("Write an answer first, even a rough one."); return; }
    setErr("");
    const r = await send(`/api/mocks/${x.id}/answer`, "POST", { turn: idx, answer, ...(followUp ? { isFollowUp: true } : {}) });
    if (!r.ok) { setErr(friendlyError(r.data.error, r.status === 429 ? "You have reached today's scoring limit. Try again tomorrow." : "Could not send that answer.")); return; }
    const fu = followUp;
    setX((v) => ({ ...v, turns: v.turns.map((u, i) => (i === idx ? { ...u, ...(fu ? { followUpAnswer: answer } : { answer }), scoring: true } : u)) }));
    setText("");
    const ok = await pollUntil((v) => !!(fu ? v.turns[idx]?.followUpScore : v.turns[idx]?.score), (v) => !v.turns[idx]?.scoring);
    if (ok === false && alive.current) {
      setText(answer);
      setX((v) => ({ ...v, turns: v.turns.map((u, i) => (i === idx ? { ...u, ...(fu ? { followUpAnswer: null } : { answer: null }), scoring: false } : u)) }));
      setErr("Scoring did not finish. Your answer is back in the box; send it again.");
    }
  }
  async function finish() {
    setErr(""); setFinishing(true);
    const r = await send(`/api/mocks/${x.id}/finish`, "POST", {});
    if (!r.ok) { setFinishing(false); setErr(friendlyError(r.data.error, "Could not finish the mock.")); return; }
    const v = readSession(r.data);
    if (v?.overall) setX(v);
    else if (!(await pollUntil((u) => !!u.overall, (u) => u.status === "done" && !u.overall))) setErr("The overall score is not ready yet. Check history in a minute.");
    if (alive.current) { setFinishing(false); onDone(); }
  }

  if (x.status === "done" || x.overall) return (
    <div className="mock" data-testid="mock-done">
      <div>
        <h1 className="page-title">Mock finished</h1>
        <p className="lede">{roundLabel(x.roundType)} round · {x.turns.filter((u) => u.answer).length} of {x.turns.length} answered</p>
      </div>
      {x.overall ? <div className="panel"><RubricCard r={x.overall} title="Overall" /></div> : <p className="muted">The overall score is not ready yet.</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <details className="more">
        <summary>Review each answer</summary>
        <ol className="mock-review">
          {x.turns.map((u, i) => (
            <li key={i}><strong>{u.question}</strong>{u.answer && <p className="mock-answer-text">{u.answer}</p>}{u.score && <p className="meta">{u.score.total} / 100{u.followUpScore ? ` · follow-up ${u.followUpScore.total} / 100` : ""}</p>}</li>
          ))}
        </ol>
      </details>
      <History items={history} current={readSummary(x)} onOpen={() => {}} hideList />
      <div className="row"><button type="button" className="btn primary" onClick={onExit}>Start another mock</button></div>
    </div>
  );

  if (!t) return <div className="error-box" role="alert"><p>This mock has no questions.</p><button className="btn" onClick={onExit}>Back</button></div>;
  const scoring = t.scoring;
  const answering = !scoring && (!t.answer || followUp);
  const question = followUp ? t.followUp! : t.question;
  const scoreCard = t.score && <div className="panel"><h2 className="mock-q mock-q-sm">{t.question}</h2><RubricCard r={t.score} title="Your answer" /></div>;

  return (
    <div className="mock" data-testid="mock-run">
      <div className="mock-run-head">
        <p className="meta">{roundLabel(x.roundType)} · Question {idx + 1} of {x.turns.length}{followUp ? " · follow-up" : ""}</p>
        <button type="button" className="btn ghost" onClick={finish} disabled={finishing || scoring || !x.turns.some((u) => u.score)}>End now</button>
      </div>
      <ol className="mock-steps" aria-hidden="true">{x.turns.map((u, i) => <li key={i} data-state={turnDone(u) ? "done" : i === idx ? "now" : undefined} />)}</ol>

      {followUp && scoreCard}
      {followUp && <p className="kicker">Follow-up</p>}
      {(!followUp && t.score) || t.followUpScore ? null : <h2 className="mock-q" tabIndex={-1}>{question}</h2>}

      {answering && (
        <form className="mock-answer" onSubmit={submit}>
          {timer && <Clock key={`${idx}-${followUp}`} />}
          <label className="field"><span>Your answer</span>
            <textarea rows={9} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} data-testid="mock-answer"
              placeholder={x.roundType === "behavioral" || x.roundType === "hr" ? "Situation, what you had to do, what you did, what changed. Use real numbers." : "Think out loud: assumptions, approach, trade-offs."} />
          </label>
          <p className="meta">{text.trim() ? text.trim().split(/\s+/).length : 0} words · two minutes spoken is about 250-300</p>
          {err && <p className="error" role="alert">{err}</p>}
          <div className="row">
            <button type="submit" className="btn primary" data-testid="mock-submit">Submit answer</button>
            {followUp && <button type="button" className="btn ghost" onClick={() => { setErr(""); last ? finish() : setIdx(idx + 1); }}>Skip follow-up</button>}
          </div>
        </form>
      )}
      {scoring && <p className="js-running" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> Scoring your answer…</p>}

      {t.score && !followUp && scoreCard}
      {t.followUpScore && <div className="panel"><h2 className="mock-q mock-q-sm">Follow-up: {t.followUp}</h2><RubricCard r={t.followUpScore} title="Your follow-up" /></div>}

      {turnDone(t) && (
        <div className="row mock-next">
          {err && <p className="error" role="alert">{err}</p>}
          {last
            ? <button type="button" className="btn primary lg" data-testid="mock-finish" onClick={finish} disabled={finishing}>{finishing ? <><Loader2 size={18} className="spin" aria-hidden="true" /> Scoring the whole mock…</> : "Finish and see overall"}</button>
            : <button type="button" className="btn primary lg" onClick={() => { setErr(""); setIdx(idx + 1); window.scrollTo({ top: 0 }); }}>Next question <ChevronRight size={18} aria-hidden="true" /></button>}
        </div>
      )}
    </div>
  );
}

function Clock() {
  const [left, setLeft] = useState(120);
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!on || left <= 0) return;
    const t = setTimeout(() => setLeft((l) => l - 1), 1000);
    return () => clearTimeout(t);
  }, [on, left]);
  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <div className="mock-clock" data-low={left <= 30 || undefined}>
      <Timer size={16} aria-hidden="true" />
      <span className="mock-clock-t" aria-hidden="true">{mm}</span>
      <span className="sr-only" role="status">{left === 30 ? "30 seconds left" : left === 0 ? "Time is up" : ""}</span>
      <span className="meta">{left === 0 ? "Time is up. Wrap up and submit." : "Aim to finish inside two minutes."}</span>
      {left > 0 && <button type="button" className="btn ghost" onClick={() => setOn(!on)}>{on ? "Pause" : "Resume"}</button>}
      {left === 0 && <button type="button" className="btn ghost" onClick={() => { setLeft(120); setOn(true); }}><RotateCcw size={16} aria-hidden="true" /> Restart</button>}
    </div>
  );
}

function History({ items: all, current, onOpen, hideList }: { items: Summary[] | null; current?: Summary | null; onOpen: (id: string) => void; hideList?: boolean }) {
  if (!all) return <div className="skeleton list-skel" aria-busy="true" />;
  // The history refetch can land before the finish is visible; always count the session on screen.
  const items = current && current.total !== null ? [...all.filter((x) => x.id !== current.id), current] : all;
  const scored = items.filter((x) => x.total !== null).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-5);
  return (
    <section className="panel mock-history" aria-labelledby="mh-h">
      <h2 id="mh-h">Your mocks</h2>
      <p className="meta">3-5 mocks per target is the useful range. After that, spend the time on new stories and real interviews.</p>
      {scored.length >= 2 ? <Trend points={scored.map((x) => x.total!)} /> : <p className="muted">{scored.length ? "One scored mock so far. Do another to see a trend." : "No scored mocks yet."}</p>}
      {!hideList && items.length > 0 && (
        <ul className="dash-list">
          {[...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8).map((x) => (
            <li key={x.id} className="dash-row">
              <div className="dash-goal-text"><span className="dash-goal-title">{roundLabel(x.roundType)}</span><span className="meta">{when(x.createdAt)}{x.questions ? ` · ${x.questions} questions` : ""}</span></div>
              {x.total !== null ? <span className="dash-score">{x.total}</span> : null}
              <button type="button" className="btn ghost" onClick={() => onOpen(x.id)}>{x.total === null ? "Resume" : "Open"}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Trend({ points }: { points: number[] }) {
  const w = 300, h = 90, pad = 14;
  const xy = points.map((p, i) => [pad + (i * (w - 2 * pad)) / Math.max(1, points.length - 1), h - pad - (p / 100) * (h - 2 * pad)] as const);
  return (
    <figure className="mock-trend">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Totals of your last ${points.length} mocks, oldest first: ${points.join(", ")} out of 100`}>
        <line x1={pad} x2={w - pad} y1={h - pad} y2={h - pad} className="mock-trend-axis" />
        <polyline points={xy.map((p) => p.join(",")).join(" ")} className="mock-trend-line" />
        {xy.map(([cx, cy], i) => <g key={i}><circle cx={cx} cy={cy} r={4} className="mock-trend-dot" /><text x={cx} y={cy - 8} textAnchor="middle" className="mock-trend-label">{points[i]}</text></g>)}
      </svg>
      <figcaption className="meta">Last {points.length} totals, oldest to newest</figcaption>
    </figure>
  );
}

export const mockHref = (q: { goalId?: string | null; applicationId?: string | null; round?: string }) => {
  const p = new URLSearchParams();
  if (q.round) p.set("round", q.round);
  if (q.goalId) p.set("goalId", q.goalId);
  if (q.applicationId) p.set("applicationId", q.applicationId);
  return `/mock${p.size ? `?${p}` : ""}`;
};
