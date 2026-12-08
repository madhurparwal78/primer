"use client";

// Prepares an application for a saved job: fit, tailored resume, cover letter, screening answers. Primer never
// submits; the last step sends the user to the employer's page and records that they applied.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink, FileText, Loader2, RotateCcw } from "lucide-react";
import type { ApplyPrepResult } from "@/lib/types";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { ProgressRing } from "@/components/progress-ring";

const FILL = "[add detail]";
// applyUrl is "" when the posting has no usable http(s) link.
type Prepared = ApplyPrepResult;
type State = { status: "loading" | "none" | "queued" | "running" | "ready" | "failed"; error?: string; result?: Prepared };

const s = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
function readPrepared(v: unknown): Prepared | undefined {
  const o = obj(v);
  if (!Object.keys(o).length) return undefined;
  return {
    fitScore: Math.round(Math.min(100, Math.max(0, typeof o.fitScore === "number" ? o.fitScore : 0))),
    reasons: (Array.isArray(o.reasons) ? o.reasons : []).filter((r): r is string => typeof r === "string" && !!r.trim()).slice(0, 5),
    resumeVersionId: s(o.resumeVersionId) || null,
    coverLetter: s(o.coverLetter),
    answers: (Array.isArray(o.answers) ? o.answers : []).map(obj).filter((a) => s(a.question)).map((a) => ({ question: s(a.question), answer: s(a.answer) })),
    applyUrl: /^https?:\/\//i.test(s(o.applyUrl)) ? s(o.applyUrl) : "",
  };
}
const fills = (t: string) => t.split(FILL).length - 1;

export function ApplyAssistant({ appId, autoStart, onApplied }: { appId: string; autoStart?: boolean; onApplied: () => void }) {
  const [st, setSt] = useState<State>({ status: "loading" });
  const [letter, setLetter] = useState("");
  const [answers, setAnswers] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);
  const [opened, setOpened] = useState(false);

  const poll = useRef<() => void>(() => {});
  const auto = useRef(autoStart);
  useEffect(() => {
    let stop = false, t: ReturnType<typeof setTimeout> | undefined;
    const tick = () => fetch(`/api/applications/${appId}/prepare`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: { status?: unknown; error?: unknown; result?: unknown }) => {
        if (stop) return;
        if (x.status === "none" && auto.current) { auto.current = false; start(); return; }
        auto.current = false;
        const status = (["none", "queued", "running", "ready", "failed"] as const).find((v) => v === x.status) ?? "none";
        const result = status === "ready" ? readPrepared(x.result) : undefined;
        setSt({ status: status === "ready" && !result ? "failed" : status, error: friendlyError(x.error, "Preparing failed. Try again."), result });
        if (result) { setLetter(result.coverLetter); setAnswers(result.answers.map((a) => a.answer)); }
        if (status === "queued" || status === "running") t = setTimeout(tick, 2500);
      })
      .catch(() => { if (!stop) setSt({ status: "failed", error: "Could not check on this application." }); });
    poll.current = () => { clearTimeout(t); tick(); };
    tick();
    return () => { stop = true; clearTimeout(t); };
  }, [appId]);

  async function start() {
    setMsg("");
    setSt({ status: "queued" });
    const r = await send(`/api/applications/${appId}/prepare`, "POST", {});
    if (!r.ok) { setSt({ status: "none" }); setMsg(friendlyError(r.data.error, r.status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start preparing.")); return; }
    poll.current();
  }
  async function markApplied() {
    setMsg("");
    const r = await send(`/api/applications/${appId}/mark-applied`, "POST", {});
    if (!r.ok) { setMsg(friendlyError(r.data.error, "Could not mark it applied.")); return; }
    setDone(true);
    onApplied();
  }

  const honest = <p className="apply-honest">Primer prepares everything; you review and press Submit on the employer&apos;s site.</p>;

  if (st.status === "loading") return <div className="apply" aria-busy="true"><div className="skeleton js-chip-skel" /></div>;
  if (st.status === "none" || st.status === "failed") return (
    <div className="apply">
      {honest}
      {st.status === "failed" && <p className="error" role="alert">{st.error}</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
      <button type="button" className="btn primary" data-testid="apply-start" onClick={start}>
        {st.status === "failed" ? <><RotateCcw size={16} aria-hidden="true" /> Try again</> : "Prepare application"}
      </button>
      <p className="meta">Uses your saved resume and this posting. Takes about a minute.</p>
    </div>
  );
  if (st.status === "queued" || st.status === "running") return (
    <div className="apply">
      {honest}
      <p className="js-running" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> {st.status === "queued" ? "Waiting to start…" : "Checking the match, tailoring your resume and drafting answers…"}</p>
    </div>
  );

  const r = st.result!;
  const open = letter.includes(FILL) || answers.some((a) => a.includes(FILL));
  const total = fills(letter) + answers.reduce((n, a) => n + fills(a), 0);
  return (
    <div className="apply" data-testid="apply-ready">
      {honest}
      <section className="apply-step" aria-label="Recruiter search match">
        <div className="js-card-top">
          <ProgressRing value={r.fitScore / 100} size={60} label="Recruiter search match" />
          <ul className="js-reasons">{r.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </div>
      </section>
      <section className="apply-step" aria-label="Resume">
        <h3>1. Resume</h3>
        {r.resumeVersionId ? (
          <p><Link className="btn ghost" href={`/resume?version=${r.resumeVersionId}`} target="_blank"><FileText size={16} aria-hidden="true" /> Open tailored resume</Link> <span className="meta">Print or save it as PDF from there.</span></p>
        ) : <p className="meta">No tailored version was made; use your saved resume.</p>}
      </section>
      {total > 0 && <p className="apply-fill" role="note"><strong>{total} {total === 1 ? "spot needs" : "spots need"} your input.</strong> Replace each {FILL} with something true. Primer will not guess it.</p>}
      <section className="apply-step" aria-label="Cover letter">
        <h3>2. Cover letter</h3>
        <FillText label="Cover letter" value={letter} onChange={setLetter} rows={10} testid="apply-cover-letter" />
      </section>
      {r.answers.length > 0 && (
        <section className="apply-step" aria-label="Screening answers">
          <h3>3. Screening answers</h3>
          {r.answers.map((a, i) => (
            <FillText key={i} label={a.question} value={answers[i] ?? ""} rows={4} onChange={(v) => setAnswers((xs) => xs.map((x, k) => (k === i ? v : x)))} />
          ))}
        </section>
      )}
      <section className="apply-step apply-final" aria-label="Submit">
        <h3>{r.answers.length ? "4" : "3"}. Submit on their site</h3>
        <p className="meta">Paste the letter and answers into the employer&apos;s form, check everything, then press their Submit button.{open && " Fill the marked spots first."}</p>
        {msg && <p className="error" role="alert">{msg}</p>}
        {done ? <p className="pill" data-state="succeeded" role="status"><Check size={14} aria-hidden="true" /> Marked as applied</p> : (
          <div className="row">
            {r.applyUrl ? (
              <a className="btn primary" href={r.applyUrl} target="_blank" rel="noopener noreferrer" data-testid="apply-open" onClick={() => setOpened(true)}>
                <ExternalLink size={16} aria-hidden="true" /> Open application page<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : <p className="meta">No application link was found. Use the posting link above.</p>}
            <button type="button" className={opened || !r.applyUrl ? "btn primary" : "btn"} data-testid="apply-mark-applied" onClick={markApplied}>I submitted it</button>
          </div>
        )}
      </section>
    </div>
  );
}

function FillText({ label, value, onChange, rows, testid }: { label: string; value: string; onChange: (v: string) => void; rows: number; testid?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const n = fills(value);
  const next = () => {
    const el = ref.current, at = value.indexOf(FILL);
    if (!el || at < 0) return;
    el.focus(); el.setSelectionRange(at, at + FILL.length);
  };
  const copy = () => navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  return (
    <div className="apply-field" data-needs-fill={n > 0 || undefined}>
      <label className="field"><span>{label}</span>
        <textarea ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid} maxLength={20000} />
      </label>
      <div className="row">
        {n > 0 && <button type="button" className="btn apply-next" onClick={next}>Fill {FILL} ({n})</button>}
        <button type="button" className="btn ghost" onClick={copy}>{copied ? <><Check size={16} aria-hidden="true" /> Copied</> : <><Copy size={16} aria-hidden="true" /> Copy</>}</button>
        <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
      </div>
    </div>
  );
}
