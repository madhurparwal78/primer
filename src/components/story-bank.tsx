"use client";

// Story bank: STAR stories tagged to competencies, reused across behavioral questions. Drafts from the resume
// arrive with [add detail] where only the user knows the answer; they cannot be saved until those are filled.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, MessagesSquare, Pencil, Plus, RotateCcw, Trash2, Wand2 } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";

export const FILL = "[add detail]";
// Examples all tell one story, so the four parts read as a whole.
const FIELDS = [
  { key: "situation", label: "Situation", hint: "Where you were and what was going on. One or two sentences.", example: "After we switched payment providers, about 4% of checkouts failed." },
  { key: "task", label: "Task", hint: "What you were responsible for, or the goal you had.", example: "I owned checkout and had to fix it before the holiday sale." },
  { key: "action", label: "Action", hint: "What you did, step by step. Say I, not we.", example: "I traced the failures to a timeout, added retries and got the provider to raise the limit." },
  { key: "result", label: "Result", hint: "What changed because of you. Put a number in it.", example: "Failed checkouts fell from 4% to 1.8% in 3 weeks, and the sale ran without an outage." },
] as const;
const COMMON = ["ownership", "conflict", "failure", "leadership", "impact", "teamwork", "ambiguity", "customer focus", "learning", "influence"];

export type Story = { id: string; title: string; situation: string; task: string; action: string; result: string; metrics: string[]; competencies: string[]; source: "user" | "resume_draft"; updatedAt: string };
type Draft = Omit<Story, "id" | "updatedAt">;
const EMPTY: Draft = { title: "", situation: "", task: "", action: "", result: "", metrics: [], competencies: [], source: "user" };

const s = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && !!v.trim()) : []);
function readStory(v: unknown): Story {
  const o = obj(v);
  return { id: s(o.id), title: s(o.title), situation: s(o.situation), task: s(o.task), action: s(o.action), result: s(o.result), metrics: strs(o.metrics), competencies: strs(o.competencies), source: o.source === "resume_draft" ? "resume_draft" : "user", updatedAt: s(o.updatedAt) };
}
// Any "[add …]" marker counts, not only FILL: drafts sometimes say [add number] or [add team size].
const HOLE = /\[add [^\]\n]{1,40}\]/i;
const holes = (t: string) => t.match(new RegExp(HOLE, "gi"))?.length ?? 0;
const fills = (d: Draft) => [d.title, d.situation, d.task, d.action, d.result, ...d.metrics].reduce((n, t) => n + holes(t), 0);

const INTRO_KEY = "primer.stories.intro-closed";

/** What a story is and how to start; stays closed once the user closes it (this browser only). */
function StoryIntro() {
  const [open, setOpen] = useState(true);
  useEffect(() => { try { setOpen(localStorage.getItem(INTRO_KEY) !== "1"); } catch { /* private mode */ } }, []);
  const toggle = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    const o = e.currentTarget.open;
    setOpen(o);
    try { if (o) localStorage.removeItem(INTRO_KEY); else localStorage.setItem(INTRO_KEY, "1"); } catch { /* private mode */ }
  };
  return (
    <details className="panel story-intro" open={open} onToggle={toggle} data-testid="story-intro">
      <summary><span className="story-intro-h">How stories work</span><span className="meta" aria-hidden="true">{open ? "Hide" : "Show"}</span></summary>
      <div className="story-intro-body">
        <div>
          <h3>One real situation, in four parts</h3>
          <p>Tell what happened as <strong>Situation</strong>, <strong>Task</strong>, <strong>Action</strong> and <strong>Result</strong>. Keep the Action about what you did. End the Result with a number: time saved, money, errors, users.</p>
        </div>
        <div>
          <h3>Why 8 to 12 stories</h3>
          <p>Most &ldquo;tell me about a time&hellip;&rdquo; questions come back to about ten themes, like conflict, failure or leadership. With 8 to 12 stories you have one ready for each, and one story can answer several questions.</p>
        </div>
        <div>
          <h3>Where they are used</h3>
          <p>Tag each story with the skills it shows. Mock interview asks about the skills you have the fewest stories for, and the practice questions in your feed draw on your stories.</p>
        </div>
        <div>
          <h3>Three ways to start</h3>
          <ul>
            <li><strong>Draft from your resume.</strong> We turn your resume into rough stories. You fill in what only you know.</li>
            <li><strong>Write one yourself.</strong> Pick a time you fixed something that was broken.</li>
            <li><strong>Practise in Mock.</strong> Answer a few questions out loud. The answers that went well are worth writing down here.</li>
          </ul>
        </div>
      </div>
    </details>
  );
}

export function StoryBank() {
  const [stories, setStories] = useState<Story[] | null>(null);
  const [cov, setCov] = useState<{ competencies: { name: string; count: number }[]; gaps: string[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; d: Draft } | null>(null);
  const [msg, setMsg] = useState("");
  const [drafting, setDrafting] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetch("/api/stories").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: unknown) => setStories((Array.isArray(x) ? x : Array.isArray(obj(x).stories) ? (obj(x).stories as unknown[]) : []).map(readStory).filter((t) => t.id)))
      .catch(() => setFailed(true));
    fetch("/api/stories/coverage").then((r) => (r.ok ? r.json() : null)).then((x: unknown) => {
      const o = obj(x);
      setCov({ competencies: (Array.isArray(o.competencies) ? o.competencies : []).map(obj).filter((c) => s(c.name)).map((c) => ({ name: s(c.name), count: typeof c.count === "number" ? c.count : 0 })), gaps: strs(o.gaps) });
    }).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async (id: string | null, d: Draft) => {
    setMsg("");
    const body = { ...d, title: d.title.trim(), metrics: d.metrics.map((m) => m.trim()).filter(Boolean) };
    const r = await send(id ? `/api/stories/${id}` : "/api/stories", id ? "PATCH" : "POST", body);
    if (!r.ok) { setMsg(friendlyError(r.data.error, "Could not save that story.")); return false; }
    setMsg("Story saved.");
    load();
    return true;
  };
  const remove = async (id: string) => {
    const r = await send(`/api/stories/${id}`, "DELETE");
    if (!r.ok) { setMsg(friendlyError(r.data.error, "Could not delete that story.")); return; }
    setStories((xs) => xs?.filter((t) => t.id !== id) ?? xs);
    load();
  };
  const startNew = (competency?: string) => {
    setEditing({ id: null, d: { ...EMPTY, competencies: competency ? [competency] : [] } });
    requestAnimationFrame(() => document.getElementById("story-editor")?.scrollIntoView({ block: "start" }));
  };
  const known = [...new Set([...COMMON, ...(cov?.competencies.map((c) => c.name) ?? []), ...(cov?.gaps ?? [])])];
  const n = stories?.length ?? 0;

  return (
    <div className="stories" data-testid="stories">
      <div className="jobs-head">
        <div>
          <h1 className="page-title">Stories</h1>
          <p className="lede">Short, true accounts of your work that answer &ldquo;tell me about a time&hellip;&rdquo; questions. Write them once, then reuse them in every interview.</p>
        </div>
      </div>
      <StoryIntro />
      <div className="row">
        <button type="button" className="btn primary" data-testid="story-draft" aria-expanded={drafting} onClick={() => setDrafting(true)}><Wand2 size={16} aria-hidden="true" /> Draft from my resume</button>
        <button type="button" className="btn" data-testid="story-new" onClick={() => startNew()}><Plus size={18} aria-hidden="true" /> Write one myself</button>
        <Link href="/mock" className="btn ghost" data-testid="story-mock"><MessagesSquare size={16} aria-hidden="true" /> Practise in Mock</Link>
      </div>

      <section className="panel story-cov" aria-labelledby="cov-h">
        <div className="panel-head">
          <h2 id="cov-h">Skills your stories cover</h2>
          <span className="meta">{stories ? `${n} of 8-12 stories` : "Loading"}</span>
        </div>
        {!cov ? <div className="skeleton story-skel" aria-busy="true" /> : (
          <ul className="story-chips" aria-label="Competencies">
            {cov.gaps.map((g) => (
              <li key={`gap-${g}`}><button type="button" className="chip story-gap" onClick={() => startNew(g)} aria-label={`No story yet for ${g}. Write one.`}>No story yet for {g}</button></li>
            ))}
            {cov.competencies.filter((c) => c.count > 0).map((c) => (
              <li key={c.name}><span className="story-has">{c.name} <span className="meta">{c.count}</span></span></li>
            ))}
            {cov.gaps.length === 0 && cov.competencies.every((c) => !c.count) && <li className="muted">Tag a story with the skills it shows, and they appear here.</li>}
          </ul>
        )}
      </section>

      {msg && <p className={msg === "Story saved." ? "meta" : "error"} role={msg === "Story saved." ? "status" : "alert"}>{msg}</p>}

      {drafting && <StoryDrafts known={known} onSave={(d) => save(null, d)} onClose={() => setDrafting(false)} />}

      {editing && (
        <section id="story-editor" className="panel" aria-labelledby="se-h">
          <h2 id="se-h" className="story-ed-h">{editing.id ? "Edit story" : "New story"}</h2>
          <StoryEditor key={editing.id ?? "new"} initial={editing.d} known={known}
            onSave={async (d) => { if (await save(editing.id, d)) setEditing(null); }} onCancel={() => setEditing(null)} />
        </section>
      )}

      {failed && !stories ? (
        <div className="error-box" role="alert"><p>Could not load your stories.</p><button className="btn" onClick={load}>Retry</button></div>
      ) : !stories ? <div className="skeleton list-skel" aria-busy="true" /> : stories.length === 0 ? (
        <p className="muted">No stories yet. Press Draft from my resume to get a few rough ones, or Write one myself about a time you fixed something that was broken.</p>
      ) : (
        <ul className="story-list">
          {stories.map((t) => <StoryCard key={t.id} t={t} onEdit={() => { setEditing({ id: t.id, d: t }); requestAnimationFrame(() => document.getElementById("story-editor")?.scrollIntoView({ block: "start" })); }} onDelete={() => remove(t.id)} />)}
        </ul>
      )}
    </div>
  );
}

function StoryCard({ t, onEdit, onDelete }: { t: Story; onEdit: () => void; onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (!confirm) return; const x = setTimeout(() => setConfirm(false), 5000); return () => clearTimeout(x); }, [confirm]);
  return (
    <li className="story-card">
      <div className="story-card-top">
        <h3>{t.title || "Untitled story"}</h3>
        <button type="button" className="icon-btn" aria-label={`Edit ${t.title || "story"}`} onClick={onEdit}><Pencil size={18} aria-hidden="true" /></button>
        <button type="button" className={confirm ? "btn danger" : "icon-btn danger"} aria-label={confirm ? "Confirm delete" : `Delete ${t.title || "story"}`} onClick={() => (confirm ? onDelete() : setConfirm(true))}>
          {confirm ? "Delete" : <Trash2 size={18} aria-hidden="true" />}
        </button>
      </div>
      {t.result && <p className="story-result">{t.result}</p>}
      {(t.competencies.length > 0 || t.metrics.length > 0) && (
        <p className="job-badges">
          {t.competencies.map((c) => <span key={c} className="pill">{c}</span>)}
          {t.metrics.length > 0 && <span className="meta">{t.metrics.length} {t.metrics.length === 1 ? "number" : "numbers"}</span>}
        </p>
      )}
    </li>
  );
}

export function StoryEditor({ initial, known, onSave, onCancel, saveLabel = "Save story", testid = "story-save" }: { initial: Draft; known: string[]; onSave: (d: Draft) => Promise<unknown>; onCancel: () => void; saveLabel?: string; testid?: string }) {
  const [d, setD] = useState<Draft>(initial);
  const [metrics, setMetrics] = useState(initial.metrics.join("\n"));
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const uid = useId();
  const cur: Draft = { ...d, metrics: metrics.split("\n") };
  const open = fills(cur);
  const holeFields = [["Title", d.title], ...FIELDS.map((f) => [f.label, d[f.key]]), ["Numbers", metrics]].filter(([, t]) => holes(t) > 0).map(([l]) => l);
  const tags = [...new Set([...known, ...d.competencies])];
  const toggle = (c: string) => setD((x) => ({ ...x, competencies: x.competencies.includes(c) ? x.competencies.filter((y) => y !== c) : [...x.competencies, c] }));
  const next = () => {
    const el = [...(form.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[type=text], textarea") ?? [])].find((e) => HOLE.test(e.value));
    const m = el?.value.match(HOLE);
    if (!el || !m) return;
    el.focus(); el.setSelectionRange(m.index!, m.index! + m[0].length);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (open) { next(); return; }
    setBusy(true);
    await onSave(cur);
    setBusy(false);
  };
  return (
    <form ref={form} className="story-ed" onSubmit={submit}>
      <div className="field">
        <label htmlFor={`${uid}-title`}><span>Title</span></label>
        <small id={`${uid}-title-h`} className="story-hint">A few words you will recognise later.</small>
        <input id={`${uid}-title`} aria-describedby={`${uid}-title-h`} type="text" required maxLength={160} value={d.title} data-needs-fill={holes(d.title) > 0 || undefined} placeholder="For example: Cut checkout errors in half" onChange={(e) => setD({ ...d, title: e.target.value })} />
      </div>
      {FIELDS.map((f) => (
        <div key={f.key} className="field" data-needs-fill={holes(d[f.key]) > 0 || undefined}>
          <label htmlFor={`${uid}-${f.key}`}><span>{f.label}</span></label>
          <small id={`${uid}-${f.key}-h`} className="story-hint">{f.hint}</small>
          <textarea id={`${uid}-${f.key}`} aria-describedby={`${uid}-${f.key}-h`} rows={3} maxLength={4000} value={d[f.key]} placeholder={`For example: ${f.example}`} onChange={(e) => setD({ ...d, [f.key]: e.target.value })} />
        </div>
      ))}
      <div className="field" data-needs-fill={holes(metrics) > 0 || undefined}>
        <label htmlFor={`${uid}-numbers`}><span>Numbers <span className="muted">(one per line)</span></span></label>
        <small id={`${uid}-numbers-h`} className="story-hint">The figures from your Result. They show the impact was real.</small>
        <textarea id={`${uid}-numbers`} aria-describedby={`${uid}-numbers-h`} rows={2} maxLength={2000} value={metrics} placeholder={"For example:\nFailed checkouts 4% to 1.8%\n3 weeks"} onChange={(e) => setMetrics(e.target.value)} />
      </div>
      <fieldset className="story-tags">
        <legend>Skills it shows</legend>
        <p className="story-hint">Pick every skill this story proves. Mock uses these to choose your questions.</p>
        <div className="chips">
          {tags.map((c) => <button key={c} type="button" className="chip" aria-pressed={d.competencies.includes(c)} onClick={() => toggle(c)}>{c}</button>)}
        </div>
        <div className="story-tag-add">
          <label className="sr-only" htmlFor={`${uid}-tag`}>Add your own skill</label>
          <input id={`${uid}-tag`} type="text" maxLength={40} value={tag} placeholder="Add your own, then press Enter" onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const t = tag.trim().toLowerCase(); if (t && !d.competencies.includes(t)) toggle(t); setTag(""); } }} />
        </div>
      </fieldset>
      {open > 0 && <p className="apply-fill" role="note" data-testid="story-holes"><strong>{open} {open === 1 ? "spot needs" : "spots need"} your input</strong> in {holeFields.join(", ")}. Replace each {FILL} with something true before saving.</p>}
      <div className="row">
        <button type="submit" className="btn primary" data-testid={testid} disabled={busy || open > 0} title={open ? `Fill in ${holeFields.join(", ")} first` : undefined}>{busy ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Saving…</> : saveLabel}</button>
        {open > 0 && <button type="button" className="btn apply-next" onClick={next}>Go to next ({open})</button>}
        <button type="button" className="btn ghost" onClick={onCancel}>{saveLabel === "Save story" ? "Cancel" : "Discard"}</button>
      </div>
    </form>
  );
}

type Job = { status: "starting" | "queued" | "running" | "ready" | "failed"; error?: string; drafts?: Draft[] };

function StoryDrafts({ known, onSave, onClose }: { known: string[]; onSave: (d: Draft) => Promise<boolean>; onClose: () => void }) {
  const [job, setJob] = useState<Job>({ status: "starting" });
  const [left, setLeft] = useState<number[]>([]);
  const [run, setRun] = useState(0);

  useEffect(() => {
    let stop = false, t: ReturnType<typeof setTimeout> | undefined;
    setJob({ status: "starting" });
    send<{ id?: string }>("/api/stories/draft-from-resume", "POST", {}).then((r) => {
      if (stop) return;
      if (!r.ok || !r.data.id) { setJob({ status: "failed", error: friendlyError(r.data.error, r.status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start drafting.") }); return; }
      const tick = () => fetch(`/api/stories/draft-from-resume/${r.data.id}`).then((x) => (x.ok ? x.json() : Promise.reject(x.status))).then((x: unknown) => {
        if (stop) return;
        const o = obj(x);
        const st = (["queued", "running", "ready", "failed"] as const).find((v) => v === o.status) ?? "queued";
        if (st === "ready") {
          const drafts = (Array.isArray(o.drafts) ? o.drafts : []).map(readStory).map(({ id: _i, updatedAt: _u, ...d }) => ({ ...d, source: "resume_draft" as const }));
          setJob({ status: "ready", drafts });
          setLeft(drafts.map((_, i) => i));
        } else if (st === "failed") setJob({ status: "failed", error: friendlyError(o.error, "Drafting failed. Try again.") });
        else { setJob({ status: st }); t = setTimeout(tick, 2500); }
      }).catch(() => { if (!stop) setJob({ status: "failed", error: "Could not check on the drafts." }); });
      tick();
    });
    return () => { stop = true; clearTimeout(t); };
  }, [run]);

  return (
    <section className="panel story-drafts" aria-labelledby="sd-h">
      <div className="panel-head">
        <h2 id="sd-h">Drafts from your resume</h2>
        <button type="button" className="btn ghost" onClick={onClose}>Close</button>
      </div>
      {job.status === "failed" ? (
        <div className="error-box" role="alert"><p>{job.error}</p><button type="button" className="btn" onClick={() => setRun((x) => x + 1)}><RotateCcw size={16} aria-hidden="true" /> Try again</button></div>
      ) : job.status !== "ready" ? (
        <p className="js-running" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> {job.status === "running" ? "Reading your resume and drafting stories…" : "Waiting to start…"}</p>
      ) : !job.drafts?.length ? (
        <p className="muted">Your resume did not have enough detail to draft from. Add experience bullets on the Resume page, or write a story yourself.</p>
      ) : left.length === 0 ? (
        <p className="meta" role="status">All drafts reviewed.</p>
      ) : (
        <>
          <p className="meta">Each draft uses only what your resume says. Fill every {FILL} with what really happened, then save the ones worth keeping.</p>
          <ol className="story-draft-list">
            {left.map((i) => (
              <li key={i} className="story-draft">
                <StoryEditor initial={job.drafts![i]} known={known} testid={`story-draft-save-${i}`}
                  onSave={async (d) => { if (await onSave(d)) setLeft((xs) => xs.filter((x) => x !== i)); }}
                  onCancel={() => setLeft((xs) => xs.filter((x) => x !== i))} saveLabel="Save this story" />
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
