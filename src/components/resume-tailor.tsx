"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, Check, CircleDashed, ExternalLink, Loader2, Printer, Trash2, X } from "lucide-react";
import type { TailorResult } from "@/lib/types";
import type { TailorV2 } from "@/components/careers";
import { PLACEHOLDER, goalKind, learnGoal, readTailor, send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { clean } from "@/components/text";
import { InfoTip } from "@/components/info-tip";

interface GoalRow { id: string; title: string; kind?: unknown; isJob?: unknown }
export interface Version { id: string; name: string; goalId: string | null; createdAt: string }
type Job = { id: string; goalId: string; title: string };
type Phase = { s: "idle" } | { s: "running"; job: Job; since: number } | { s: "done"; job: Job; r: TailorV2 } | { s: "failed"; msg: string };

const JOB_KEY = "primer:tailor-job";
const digits = (t: string) => new Set(t.match(/\d+(?:[.,]\d+)?/g) ?? []);
/** "Safe" = rewording only: no number appears that the original bullet did not have, and it is not much longer. */
const isSafe = (b: TailorResult["bullets"][number]) => {
  if (b.after.includes(PLACEHOLDER)) return false;
  const had = digits(b.before);
  return [...digits(b.after)].every((d) => had.has(d)) && b.after.length <= b.before.length * 1.6 + 20;
};

/** `hasResume`: tailoring rewrites the user's own resume, so without one it explains that and offers learning instead. */
export function ResumeTailor({ beforeStart, onOpen, onPrint, preselectGoal, appId, hasResume = true }: {
  hasResume?: boolean;
  beforeStart: () => Promise<void>;
  onOpen: (v: Version) => void;
  onPrint: (v: Version) => void;
  preselectGoal?: string | null;
  appId?: string | null;
}) {
  const [goals, setGoals] = useState<GoalRow[] | null>(null);
  const [source, setSource] = useState<string>("");     // goal id or "paste"
  const [jd, setJd] = useState("");
  const [phase, setPhase] = useState<Phase>({ s: "idle" });
  const [startErr, setStartErr] = useState("");
  const [learning, setLearning] = useState(false);
  // No resume needed: the pasted job becomes a learning goal (its skills, then interview questions).
  async function learnJob() {
    setStartErr("");
    setLearning(true);
    const { ok, data } = await send<{ id?: string }>("/api/goals/from-job", "POST", { jobText: jd.trim() });
    if (ok && data.id) { location.assign(`/goals/${data.id}`); return; }
    setLearning(false);
    setStartErr(friendlyError(data.error, "Could not make a learning goal from that job. Try again."));
  }
  const [versions, setVersions] = useState<Version[] | null>(null);

  const loadVersions = useCallback(() => {
    fetch("/api/resume/versions").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { versions?: unknown }) => setVersions((Array.isArray(d.versions) ? d.versions : [])
        .filter((v): v is Version => !!v && typeof v === "object" && typeof (v as Version).id === "string")
        .map((v) => ({ id: v.id, name: typeof v.name === "string" && v.name ? v.name : "Tailored resume", goalId: v.goalId ?? null, createdAt: String(v.createdAt ?? "") }))))
      .catch(() => setVersions([]));
  }, []);
  useEffect(loadVersions, [loadVersions]);

  useEffect(() => {
    fetch("/api/goals").then((r) => (r.ok ? r.json() : null)).then((d: { goals?: GoalRow[] } | null) => {
      const list = (d?.goals ?? []).filter((g) => goalKind(g) !== "learn");
      setGoals(list);
      setSource((cur) => cur || (preselectGoal && list.some((g) => g.id === preselectGoal) ? preselectGoal : list[0]?.id ?? "paste"));
    }).catch(() => { setGoals([]); setSource("paste"); });
  }, [preselectGoal]);

  // A tailoring job keeps running if the page is left; pick it back up on return. Otherwise show the latest result.
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(JOB_KEY) ?? "null") as Job | null;
      if (saved?.id) { setPhase({ s: "running", job: saved, since: Date.now() }); return; }
    } catch { /* ignore */ }
    let stop = false;
    loadLatest().then((l) => { if (!stop && l) setPhase((p) => (p.s === "idle" ? l : p)); });
    return () => { stop = true; };
  }, []);

  const running = phase.s === "running" ? phase.job.id : null;
  useEffect(() => {
    if (!running || phase.s !== "running") return;
    const job = phase.job;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/resume/tailor/${running}`).catch(() => null);
      if (stop || !r) return;
      if (r.status === 404) { sessionStorage.removeItem(JOB_KEY); setPhase({ s: "failed", msg: "That tailoring job is gone. Start again." }); return; }
      if (!r.ok) return;
      const d = (await r.json().catch(() => ({}))) as { status?: string; error?: string; result?: unknown };
      const res = readTailor(d.result);
      if (res) { sessionStorage.removeItem(JOB_KEY); setPhase({ s: "done", job, r: res }); }
      else if (d.status === "failed") { sessionStorage.removeItem(JOB_KEY); setPhase({ s: "failed", msg: friendlyError(d.error, "Tailoring stopped before it finished. Try again.") }); }
    };
    tick();
    const t = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [running]);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setStartErr("");
    const paste = source === "paste";
    if (paste && jd.trim().length < 50) { setStartErr("Paste at least 50 characters of the job description."); return; }
    await beforeStart();
    const { ok, status, data } = await send<{ id?: string }>("/api/resume/tailor", "POST", paste ? { jobText: jd.trim() } : { goalId: source });
    if (!ok || !data.id) {
      setStartErr(friendlyError(data.error, status === 429 ? "You have reached today's tailoring limit. Try again tomorrow." : "Tailoring could not start. Try again."));
      return;
    }
    const title = paste ? (jd.trim().split("\n")[0].slice(0, 60) || "Pasted job") : clean(goals?.find((g) => g.id === source)?.title ?? "Job");
    const job = { id: data.id, goalId: paste ? "" : source, title };
    sessionStorage.setItem(JOB_KEY, JSON.stringify(job));
    setPhase({ s: "running", job, since: Date.now() });
  }

  return (
    <section className="panel tailor no-print" aria-labelledby="tailor-h">
      <div className="panel-head"><h2 id="tailor-h">Tailor to a job</h2></div>
      <p className="tailor-promise">Primer only rewords what your resume already says. It never adds experience.</p>
      {!hasResume && (
        <p className="notice" role="note" data-testid="tailor-needs-resume">
          <strong>Add your resume first.</strong> Tailoring rewrites your own resume for a job, so upload or paste it above
          (or start from scratch). No resume yet? Paste the job below and press <strong>Learn what this job needs</strong>:
          Primer builds a learning feed from the job&apos;s skills and its likely interview questions.
        </p>
      )}

      {(phase.s === "idle" || phase.s === "failed") && (
        <form className="tailor-form" onSubmit={start}>
          <label className="field">
            <span>Job</span>
            <select value={source} onChange={(e) => setSource(e.target.value)} data-testid="tailor-source" disabled={goals === null}>
              {(goals ?? []).map((g) => <option key={g.id} value={g.id}>{clean(g.title)}</option>)}
              <option value="paste">Paste a job description</option>
            </select>
          </label>
          {source === "paste" && (
            <label className="field">
              <span>Job description</span>
              <textarea rows={6} value={jd} onChange={(e) => setJd(e.target.value)} maxLength={20000} data-testid="tailor-jd" placeholder="Paste the posting" />
            </label>
          )}
          <div className="row">
            <button type="submit" className="btn primary" data-testid="tailor-start" disabled={goals === null || !hasResume}>Tailor my resume</button>
            {source === "paste" && (
              <button type="button" className="btn" data-testid="tailor-learn" disabled={learning || jd.trim().length < 50} onClick={learnJob}
                title={jd.trim().length < 50 ? "Paste the job description first (at least 50 characters)" : undefined}>
                {learning ? "Making your feed…" : "Learn what this job needs"}
              </button>
            )}
            <span className="meta">{hasResume ? "Uses your saved resume. Nothing changes until you save a version." : "Tailoring needs your resume; learning doesn't."}</span>
          </div>
          {(startErr || phase.s === "failed") && <p className="error" role="alert">{startErr || (phase.s === "failed" ? phase.msg : "")}</p>}
        </form>
      )}

      {phase.s === "running" && <Running since={phase.since} title={phase.job.title} onCancel={() => { sessionStorage.removeItem(JOB_KEY); setPhase({ s: "idle" }); }} />}

      {phase.s === "done" && (
        <TailorView key={phase.job.id} jobId={phase.job.id} title={phase.job.title} r={phase.r} appId={appId}
          onSaved={() => loadVersions()} onReset={() => setPhase({ s: "idle" })} />
      )}

      <div className="versions">
        <h3>Saved versions</h3>
        {versions === null ? <p className="meta" aria-busy="true">Loading…</p> : versions.length === 0 ? (
          <p className="meta">None yet. Each tailored resume you save shows up here, and your main resume stays as it is.</p>
        ) : (
          <ul className="version-list">
            {versions.map((v) => <VersionRow key={v.id} v={v} onOpen={onOpen} onPrint={onPrint} onDeleted={loadVersions} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Latest finished tailoring from the API ({job: null} for a new user). */
async function loadLatest(): Promise<Phase | null> {
  const r = await fetch("/api/resume/tailor?latest=1").catch(() => null);
  if (!r?.ok) return null;
  const d = (await r.json().catch(() => null)) as { job?: Record<string, unknown> | null } | null;
  const raw = d?.job;
  if (!raw || typeof raw !== "object") return null;
  const res = readTailor(raw.result);
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!res || !id) return null;
  const title = typeof raw.title === "string" && raw.title ? clean(raw.title) : "your last job";
  return { s: "done", job: { id, goalId: typeof raw.goalId === "string" ? raw.goalId : "", title }, r: res };
}

function Running({ since, title, onCancel }: { since: number; title: string; onCancel: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.floor((now - since) / 1000);
  return (
    <div className="tailor-running" role="status" data-testid="tailor-running">
      <p><Loader2 size={18} className="spin" aria-hidden="true" /> Comparing your resume with <strong>{title}</strong></p>
      <div className="bar indeterminate" aria-hidden="true"><i /></div>
      <p className="meta">
        <span className="mono">{Math.floor(sec / 60)}:{String(sec % 60).padStart(2, "0")}</span> · Reading the job, matching keywords, then rewording bullets. On a local model this can take several minutes; you can leave this page.
      </p>
      <button type="button" className="btn ghost" onClick={onCancel}>Stop waiting</button>
    </div>
  );
}

function TailorView({ jobId, title, r, appId, onSaved, onReset }: {
  jobId: string; title: string; r: TailorV2; appId?: string | null; onSaved: () => void; onReset: () => void;
}) {
  const [accept, setAccept] = useState<Set<number>>(() => new Set());
  const [summary, setSummary] = useState(false);
  const [skills, setSkills] = useState(false);
  const [name, setName] = useState(() => `${title} · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`.slice(0, 80));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fills, setFills] = useState<Record<number, string>>({});
  const needsFill = (i: number) => r.bullets[i].after.includes(PLACEHOLDER) && !(fills[i] ?? "").trim();
  const finalText = (i: number) => r.bullets[i].after.split(PLACEHOLDER).join((fills[i] ?? "").trim());
  const [learn, setLearn] = useState<Record<string, string | "busy" | "error">>({});

  const set = (i: number, on: boolean) => setAccept((s) => { const n = new Set(s); if (on) n.add(i); else n.delete(i); return n; });
  const safe = r.bullets.map((b, i) => (isSafe(b) ? i : -1)).filter((i) => i >= 0);

  async function save() {
    if ([...accept].some(needsFill)) { setMsg({ ok: false, text: "Fill in every [add metric] you accepted, or reject that suggestion." }); return; }
    setSaving(true);
    setMsg(null);
    const { ok, data } = await send<{ versionId?: string }>(`/api/resume/tailor/${jobId}/apply`, "POST", {
      accept: [...accept].sort((a, b) => a - b), summary, skills, name: name.trim() || undefined,
      edits: Object.fromEntries([...accept].filter((i) => r.bullets[i].after.includes(PLACEHOLDER)).map((i) => [String(i), finalText(i)])),
    });
    setSaving(false);
    if (!ok || !data.versionId) { setMsg({ ok: false, text: friendlyError(data.error, "Could not save this version. Try again.") }); return; }
    if (appId) await send(`/api/applications/${appId}`, "PATCH", { resumeVersionId: data.versionId });
    setMsg({ ok: true, text: `Saved “${name.trim() || "Tailored resume"}”. Your main resume is unchanged.` });
    onSaved();
  }

  async function addGoal(gap: string) {
    setLearn((l) => ({ ...l, [gap]: "busy" }));
    const { ok, data } = await learnGoal(gap);
    setLearn((l) => ({ ...l, [gap]: ok && data.id ? data.id : "error" }));
  }

  const gain = Math.max(0, r.scoreAfter - r.scoreBefore);
  return (
    <div className="tailor-result" data-testid="tailor-result">
      <div className="score" data-testid="tailor-score" style={{ "--b": r.scoreBefore, "--a": r.scoreAfter } as React.CSSProperties}>
        <p className="score-nums"><strong>{r.scoreBefore}</strong><span aria-hidden="true">→</span><strong className="after">{r.scoreAfter}</strong><span className="meta">/ 100 recruiter search match</span><InfoTip tip="resume.tailorScore" label="Recruiter search match" /></p>
        <div className="score-bar" role="img" aria-label={`Recruiter search match ${r.scoreBefore} now, up to ${r.scoreAfter} with every suggestion accepted`}>
          <i className="after" /><i className="before" />
        </div>
        <p className="meta" data-testid="tailor-gain">{gain > 0 ? `Up to +${gain} if you accept every suggestion.`
          : !r.missingKeywords.length && !r.keywords.some((k) => !k.inResume) ? "Your resume already covers what this job asks for."
          : "Rewrites make your bullets stronger; the search match only changes when skills recruiters search for appear."}</p>
      </div>

      {r.keywords.length > 0 ? (
        <div>
          <h3>What this job asks for <span className="meta">most important first</span></h3>
          <ol className="kw-rank" data-testid="tailor-keywords">
            {r.keywords.map((k) => (
              <li key={k.term} data-in={k.inResume || undefined}>
                {k.inResume ? <Check size={16} aria-hidden="true" /> : <CircleDashed size={16} aria-hidden="true" />}
                <span>{k.term}</span><small>{k.inResume ? "on your resume" : "missing"}</small>
              </li>
            ))}
          </ol>
        </div>
      ) : r.missingKeywords.length > 0 && (
        <div><h3>Missing keywords</h3><ul className="kw kw-miss">{r.missingKeywords.map((k) => <li key={k}>{k}</li>)}</ul></div>
      )}

      {r.gaps.length > 0 && (
        <div>
          <h3>Gaps to learn, not to claim<InfoTip tip="resume.gaps" label="Gaps" /></h3>
          <p className="meta">The job asks for these and your resume does not show them. Primer will not add them; it can help you learn them.</p>
          <ul className="gap-list">
            {r.gaps.map((g) => {
              const st = learn[g];
              return (
                <li key={g}>
                  <span>{g}</span>
                  {st && st !== "busy" && st !== "error" ? (
                    <Link className="btn ghost" href={`/goals/${st}`}><Check size={16} aria-hidden="true" /> Goal created</Link>
                  ) : (
                    <button type="button" className="btn ghost" disabled={st === "busy"} onClick={() => addGoal(g)}>
                      <BookOpen size={16} aria-hidden="true" /> {st === "busy" ? "Creating…" : st === "error" ? "Try again" : "Learn this"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {r.summary && (
        <div className="diff-block">
          <label className="toggle"><input type="checkbox" checked={summary} onChange={(e) => setSummary(e.target.checked)} data-testid="tailor-summary" /><span>Use the reworded summary</span></label>
          <p className="diff lines"><del>{r.summary.before || "(no summary)"}</del><ins data-testid="tailor-summary-after">{r.summary.after}</ins></p>
        </div>
      )}
      {r.skillsSection && (r.skillsSection.functional.length > 0 || r.skillsSection.technical.length > 0) ? (
        <div className="diff-block">
          <label className="toggle"><input type="checkbox" checked={skills} onChange={(e) => setSkills(e.target.checked)} data-testid="tailor-skills" /><span>Use this skills section</span></label>
          <dl className="skill-groups" data-testid="tailor-skill-groups">
            {r.skillsSection.functional.length > 0 && <div><dt>Functional competencies</dt><dd>{r.skillsSection.functional.join(" | ")}</dd></div>}
            {r.skillsSection.technical.length > 0 && <div><dt>Technical tools</dt><dd>{r.skillsSection.technical.join(" | ")}</dd></div>}
          </dl>
          <p className="meta">Only skills your resume already shows, in the order this job cares about.</p>
        </div>
      ) : r.skillsToAdd.length > 0 && (
        <div className="diff-block">
          <label className="toggle"><input type="checkbox" checked={skills} onChange={(e) => setSkills(e.target.checked)} data-testid="tailor-skills" /><span>Add skills your resume already shows</span></label>
          <ul className="kw">{r.skillsToAdd.map((k) => <li key={k}>{k}</li>)}</ul>
        </div>
      )}

      {r.bullets.length > 0 ? (
        <div>
          <div className="row suggest-head">
            <h3>Suggested rewording <span className="meta">{accept.size} of {r.bullets.length} accepted</span></h3>
            <button type="button" className="btn ghost" disabled={!safe.length} onClick={() => setAccept(new Set(safe))} data-testid="tailor-accept-safe"
              title="Accepts every suggestion that adds no new numbers">Accept all safe ({safe.length})</button>
          </div>
          <ol className="suggestions">
            {r.bullets.map((b, i) => {
              const on = accept.has(i);
              return (
                <li key={i} data-accepted={on || undefined}>
                  <p className="meta">{b.section === "projects" ? "Project" : "Experience"} {b.entry + 1}, bullet {b.index + 1}{!isSafe(b) && <span className="warn"> · {b.after.includes(PLACEHOLDER) ? "add your real number" : "adds a number, check it is true"}</span>}</p>
                  <p className="diff"><del>{b.before}</del>
                    <ins>{b.after.includes(PLACEHOLDER) ? b.after.split(PLACEHOLDER).map((part, k, all) => (
                      <span key={k}>{part}{k < all.length - 1 && (
                        <input className="fill" value={fills[i] ?? ""} placeholder="add metric" size={Math.max(10, (fills[i] ?? "").length + 1)}
                          aria-label={`Metric for suggestion ${i + 1}, only if true`} data-testid={`tailor-fill-${i}`}
                          onChange={(e) => { const v = e.target.value; setFills((f) => ({ ...f, [i]: v })); if (!v.trim()) set(i, false); }} />
                      )}</span>
                    )) : b.after}</ins>
                  </p>
                  {b.after.includes(PLACEHOLDER) && <p className="meta">Type a real number you can back up, or reject this one. Primer will not guess it.</p>}
                  {b.reason && <p className="reason">{b.reason}</p>}
                  {b.keywordsAdded.length > 0 && <ul className="kw">{b.keywordsAdded.map((k) => <li key={k}>{k}</li>)}</ul>}
                  <div className="seg" role="group" aria-label={`Suggestion ${i + 1}`}>
                    <button type="button" aria-pressed={on} data-testid={`tailor-accept-${i}`} disabled={needsFill(i)} title={needsFill(i) ? "Fill in the metric first" : undefined} onClick={() => set(i, true)}><Check size={16} aria-hidden="true" /> Accept</button>
                    <button type="button" aria-pressed={!on} data-testid={`tailor-reject-${i}`} onClick={() => set(i, false)}><X size={16} aria-hidden="true" /> Reject</button>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : <p className="meta">No bullet needs rewording for this job.</p>}

      <div className="save-version">
        <label className="field"><span>Version name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} data-testid="tailor-name" />
        </label>
        <div className="row">
          <button type="button" className="btn primary" onClick={save} disabled={saving} data-testid="tailor-save">{saving ? "Saving…" : "Save as a new version"}</button>
          <button type="button" className="btn ghost" onClick={onReset}>Tailor for another job</button>
        </div>
        {msg && <p className={msg.ok ? "notice" : "error"} role={msg.ok ? "status" : "alert"} data-testid="tailor-msg">{msg.text}</p>}
      </div>
    </div>
  );
}

function VersionRow({ v, onOpen, onPrint, onDeleted }: { v: Version; onOpen: (v: Version) => void; onPrint: (v: Version) => void; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState(false);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 5000); return () => clearTimeout(t); }, [confirm]);
  async function del() {
    if (!confirm) { setConfirm(true); return; }
    const { ok } = await send(`/api/resume/versions/${v.id}`, "DELETE");
    if (ok) onDeleted(); else { setErr(true); setConfirm(false); }
  }
  const when = Date.parse(v.createdAt);
  return (
    <li data-testid="resume-version">
      <span className="v-main"><strong>{v.name}</strong>{Number.isFinite(when) && <small className="meta">{new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</small>}</span>
      <span className="v-actions">
        <button type="button" className="icon-btn" aria-label={`Open ${v.name}`} onClick={() => onOpen(v)} data-testid="version-open"><ExternalLink size={18} aria-hidden="true" /></button>
        <button type="button" className="icon-btn" aria-label={`Print ${v.name}`} onClick={() => onPrint(v)} data-testid="version-print"><Printer size={18} aria-hidden="true" /></button>
        <button type="button" className={confirm ? "btn danger" : "icon-btn danger"} aria-label={confirm ? `Confirm delete ${v.name}` : `Delete ${v.name}`} onClick={del} data-testid="version-delete">
          {confirm ? "Delete" : <Trash2 size={18} aria-hidden="true" />}
        </button>
      </span>
      {err && <span className="error">Could not delete. Try again.</span>}
    </li>
  );
}
