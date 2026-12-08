"use client";

import { QaThrow } from "@/components/error-view";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Check, Download, Minus, Plus, X } from "lucide-react";
import { scoreBullet } from "@/components/bullet-coach";
import { ResumeTailor, type Version } from "@/components/resume-tailor";
import { ResumeImport } from "@/components/resume-import";

interface Entry { company: string; title: string; location: string; start: string; end: string; bullets: string[] }
interface Edu { school: string; degree: string; start: string; end: string; details: string }
interface Project { name: string; url: string; bullets: string[] }
interface LinkItem { label: string; url: string }
interface Resume {
  name: string; headline: string; email: string; phone: string; location: string;
  links: LinkItem[]; summary: string; experience: Entry[]; education: Edu[]; skills: string[]; projects: Project[];
  skillGroups?: { functional: string[]; technical: string[] };
}
interface GoalRow { id: string; title: string; isJob?: unknown }

const VALIDATION: Record<string, string> = { email: "Enter an email like name@example.com.", url: "Enter a full link starting with https://" };

/** Input that checks itself on blur (native email/url rules) and explains what is wrong inline. */
function CheckedInput({ type, value, onChange, ...rest }: Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange"> & { value: string; onChange: (v: string) => void }) {
  const [bad, setBad] = useState(false);
  const id = useId();
  const msg = typeof type === "string" ? VALIDATION[type] : undefined;
  return (
    <>
      <input {...rest} type={type} value={value} aria-invalid={bad || undefined} aria-describedby={bad ? id : undefined}
        onChange={(e) => { onChange(e.target.value); if (bad) setBad(!e.currentTarget.validity.valid); }}
        onBlur={(e) => setBad(!!msg && !e.currentTarget.validity.valid)} />
      {bad && msg && <span className="field-error" id={id}>{msg}</span>}
    </>
  );
}
type Match = { score: number; matched: string[]; missing: string[] };

const EMPTY: Resume = { name: "", headline: "", email: "", phone: "", location: "", links: [], summary: "", experience: [], education: [], skills: [], projects: [] };
const newEntry = (): Entry => ({ company: "", title: "", location: "", start: "", end: "", bullets: [""] });
const newEdu = (): Edu => ({ school: "", degree: "", start: "", end: "", details: "" });
const newProject = (): Project => ({ name: "", url: "", bullets: [""] });

// The API is owned by another module; coerce whatever it returns into a complete Resume.
function normalize(v: unknown): Resume {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const s = (x: unknown) => (typeof x === "string" ? x : "");
  const arr = (x: unknown) => (Array.isArray(x) ? x.filter((e) => e && typeof e === "object") as Record<string, unknown>[] : []);
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((e): e is string => typeof e === "string") : []);
  return {
    name: s(o.name), headline: s(o.headline), email: s(o.email), phone: s(o.phone), location: s(o.location), summary: s(o.summary),
    links: arr(o.links).map((l) => ({ label: s(l.label), url: s(l.url) })),
    experience: arr(o.experience).map((e) => ({ company: s(e.company), title: s(e.title), location: s(e.location), start: s(e.start), end: s(e.end), bullets: strs(e.bullets) })),
    education: arr(o.education).map((e) => ({ school: s(e.school), degree: s(e.degree), start: s(e.start), end: s(e.end), details: s(e.details) })),
    skills: strs(o.skills),
    projects: arr(o.projects).map((p) => ({ name: s(p.name), url: s(p.url), bullets: strs(p.bullets) })),
    ...(o.skillGroups && typeof o.skillGroups === "object"
      ? { skillGroups: { functional: strs((o.skillGroups as Record<string, unknown>).functional), technical: strs((o.skillGroups as Record<string, unknown>).technical) } } : {}),
  };
}

function move<T>(list: T[], i: number, d: number): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

function EntryTools({ i, n, label, onMove, onRemove }: { i: number; n: number; label: string; onMove: (d: number) => void; onRemove: () => void }) {
  return (
    <div className="entry-tools">
      <span className="folio">{String(i + 1).padStart(2, "0")}</span>
      <button type="button" className="icon-btn" onClick={() => onMove(-1)} disabled={i === 0} aria-label={`Move ${label} up`}><ArrowUp size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-btn" onClick={() => onMove(1)} disabled={i === n - 1} aria-label={`Move ${label} down`}><ArrowDown size={18} aria-hidden="true" /></button>
      <button type="button" className="icon-btn danger" onClick={onRemove} aria-label={`Remove ${label}`}><X size={18} aria-hidden="true" /></button>
    </div>
  );
}

function Bullets({ items, onChange, label }: { items: string[]; onChange: (b: string[]) => void; label: string }) {
  return (
    <fieldset className="bullets">
      <legend>Bullet points</legend>
      {items.map((b, i) => (
        <div key={i} className="bullet-row">
          <textarea rows={2} value={b} aria-label={`${label}, bullet ${i + 1}`}
            placeholder="Did what, how, with what result"
            onChange={(e) => onChange(items.map((x, k) => (k === i ? e.target.value : x)))} />
          <button type="button" className="icon-btn danger" aria-label={`Remove bullet ${i + 1}`} onClick={() => onChange(items.filter((_, k) => k !== i))}><X size={18} aria-hidden="true" /></button>
          <BulletCoach text={b} />
        </div>
      ))}
      <button type="button" className="btn add" onClick={() => onChange([...items, ""])}><Plus size={16} aria-hidden="true" /> Add bullet</button>
    </fieldset>
  );
}

// XYZ check under each bullet: which parts are there, plus the template in the bullet's own words when it is weak.
function BulletCoach({ text }: { text: string }) {
  const sc = scoreBullet(text);
  if (!sc) return null;
  const chip = (on: boolean, label: string, tip: string) => (
    <span className="bc-chip" data-on={on || undefined} title={tip}>
      {on ? <Check size={12} aria-hidden="true" /> : <Minus size={12} aria-hidden="true" />}{label}<span className="sr-only">{on ? " present" : " missing"}</span>
    </span>
  );
  return (
    <div className="bullet-coach" data-testid="bullet-coach" data-label={sc.label}>
      {chip(sc.result, "Result", "An outcome verb: increased, reduced, saved")}
      {chip(sc.measure, "Measure", "A number, %, money, time or scale")}
      {chip(sc.method, "Method", "by, using, with or through what")}
      <span className="bc-label" data-label={sc.label}>{sc.label}</span>
      {sc.hint && <p className="bc-hint">{sc.hint}</p>}
    </div>
  );
}

function Field({ label, value, onChange, type = "text", testid, placeholder, autoComplete }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; testid?: string; placeholder?: string; autoComplete?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <CheckedInput type={type} value={value} data-testid={testid} placeholder={placeholder} autoComplete={autoComplete} onChange={onChange} />
    </label>
  );
}

const dates = (a: string, b: string) => [a, b].filter(Boolean).join(" – ");

function Preview({ r }: { r: Resume }) {
  const contact = [r.email, r.phone, r.location, ...r.links.filter((l) => l.url).map((l) => l.url)].filter(Boolean);
  const exp = r.experience.filter((e) => e.company || e.title);
  const edu = r.education.filter((e) => e.school || e.degree);
  const proj = r.projects.filter((p) => p.name);
  const empty = !r.name && !r.summary && !exp.length && !edu.length && !r.skills.length && !proj.length;
  return (
    <article className="resume-sheet" data-testid="resume-preview" aria-label="Resume preview">
      {empty ? (
        <p className="muted">Your resume appears here as you type.</p>
      ) : (
        <>
          <h2 className="r-name">{r.name || "Your name"}</h2>
          {r.headline && <p className="r-headline">{r.headline}</p>}
          {contact.length > 0 && <p className="r-contact">{contact.join(" | ")}</p>}
          {r.summary && (<><h3>Summary</h3><p>{r.summary}</p></>)}
          {exp.length > 0 && (
            <>
              <h3>Experience</h3>
              {exp.map((e, i) => (
                <div key={i} className="r-entry">
                  <p className="r-line"><strong>{[e.title, e.company].filter(Boolean).join(", ")}</strong>{e.location && `, ${e.location}`}</p>
                  {dates(e.start, e.end) && <p className="r-dates">{dates(e.start, e.end)}</p>}
                  {e.bullets.some(Boolean) && <ul>{e.bullets.filter(Boolean).map((b, k) => <li key={k}>{b}</li>)}</ul>}
                </div>
              ))}
            </>
          )}
          {edu.length > 0 && (
            <>
              <h3>Education</h3>
              {edu.map((e, i) => (
                <div key={i} className="r-entry">
                  <p className="r-line"><strong>{[e.degree, e.school].filter(Boolean).join(", ")}</strong></p>
                  {dates(e.start, e.end) && <p className="r-dates">{dates(e.start, e.end)}</p>}
                  {e.details && <p>{e.details}</p>}
                </div>
              ))}
            </>
          )}
          {r.skillGroups && (r.skillGroups.functional.length > 0 || r.skillGroups.technical.length > 0) ? (
            <>
              <h3>Skills</h3>
              {r.skillGroups.functional.length > 0 && <p><strong>Functional competencies:</strong> {r.skillGroups.functional.join(" | ")}</p>}
              {r.skillGroups.technical.length > 0 && <p><strong>Technical tools:</strong> {r.skillGroups.technical.join(" | ")}</p>}
            </>
          ) : r.skills.length > 0 && (<><h3>Skills</h3><p>{r.skills.join(", ")}</p></>)}
          {proj.length > 0 && (
            <>
              <h3>Projects</h3>
              {proj.map((p, i) => (
                <div key={i} className="r-entry">
                  <p className="r-line"><strong>{p.name}</strong>{p.url && `, ${p.url}`}</p>
                  {p.bullets.some(Boolean) && <ul>{p.bullets.filter(Boolean).map((b, k) => <li key={k}>{b}</li>)}</ul>}
                </div>
              ))}
            </>
          )}
        </>
      )}
    </article>
  );
}

export default function ResumePage() {
  const [r, setR] = useState<Resume>(EMPTY);
  const [skillsText, setSkillsText] = useState("");
  const [loaded, setLoaded] = useState<"loading" | "ok" | "error">("loading");
  const [status, setStatus] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [goals, setGoals] = useState<GoalRow[] | null>(null);
  const [goalId, setGoalId] = useState("");
  const [match, setMatch] = useState<{ state: "idle" | "loading" | "error" } | { state: "done"; m: Match }>({ state: "idle" });

  const load = useCallback(() => {
    setLoaded("loading");
    fetch("/api/resume")
      .then((x) => (x.ok ? x.json() : Promise.reject(x.status)))
      .then((d: { resume?: unknown }) => {
        const n = normalize(d.resume);
        setR(n);
        setSkillsText(n.skills.join(", "));
        setLoaded("ok");
      })
      .catch(() => setLoaded("error"));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    fetch("/api/goals").then((x) => x.json()).then((d: { goals?: GoalRow[] }) => {
      const all = d.goals ?? [];
      // Only goals built from a job description can be matched; older APIs without isJob fall back to the title prefix.
      const list = all.some((g) => typeof g.isJob === "boolean") ? all.filter((g) => g.isJob === true) : all.filter((g) => /^prepare for/i.test(g.title));
      setGoals(list);
      setGoalId(list[0]?.id ?? "");
    }).catch(() => setGoals([]));
  }, []);

  // A saved tailored version can be opened in the preview (read-only) and printed with the same print stylesheet.
  const [viewing, setViewing] = useState<{ v: Version; resume: Resume } | null>(null);
  const [viewErr, setViewErr] = useState("");
  const [printNext, setPrintNext] = useState(false);
  const [params, setParams] = useState<{ goal: string | null; app: string | null }>({ goal: null, app: null });
  const openVersion = useCallback(async (v: Version, print = false) => {
    setViewErr("");
    try {
      const x = await fetch(`/api/resume/versions/${v.id}`);
      if (!x.ok) throw new Error(String(x.status));
      const d = (await x.json()) as { resume?: unknown };
      setViewing({ v, resume: normalize(d.resume) });
      if (print) setPrintNext(true);
      else document.getElementById("resume-preview-top")?.scrollIntoView({ block: "start" });
    } catch {
      setViewErr("Could not open that version.");
    }
  }, []);
  useEffect(() => {
    if (!printNext || !viewing) return;
    setPrintNext(false);
    const t = setTimeout(() => window.print(), 50);
    return () => clearTimeout(t);
  }, [printNext, viewing]);
  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    setParams({ goal: sp.get("goal"), app: sp.get("app") });
    const vid = sp.get("version");
    if (vid) openVersion({ id: vid, name: "Tailored version", goalId: null, createdAt: "" });
  }, [openVersion]);

  // Import review: the draft sits in the editor unsaved (autosave paused) until "Save as my resume" or "Discard".
  const [review, setReview] = useState<{ prev: Resume; prevSkills: string; replaces: boolean; warnings: string[] } | null>(null);
  const [scratch, setScratch] = useState(false);
  const cur = useRef({ r, skillsText });
  cur.current = { r, skillsText };
  const hasContent = (x: Resume) => !!(x.name || x.summary || x.experience.length || x.education.length || x.skills.length || x.projects.length);
  const onDraft = useCallback((draft: unknown, warnings: string[]) => {
    const { r: prev, skillsText: prevSkills } = cur.current;
    const n = normalize(draft);
    setReview({ prev, prevSkills, replaces: hasContent(prev), warnings });
    setR(n);
    setSkillsText(n.skills.join(", "));
    setStatus("idle");
    window.scrollTo({ top: 0 });
  }, []);

  const update = (patch: Partial<Resume>) => { setStatus("dirty"); setR((x) => ({ ...x, ...patch })); };
  // Removing an entry is instant but reversible: a toast offers Undo for 8 seconds (autosave picks up either state).
  const [undo, setUndo] = useState<{ label: string; prev: Resume } | null>(null);
  const remove = (label: string, patch: Partial<Resume>) => { setUndo({ label, prev: r }); update(patch); };
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(t);
  }, [undo]);

  const save = useCallback(async (data: Resume) => {
    setStatus("saving");
    try {
      const x = await fetch("/api/resume", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      if (!x.ok) throw new Error(String(x.status));
      setStatus("saved");
      setSavedAt(new Date());
    } catch {
      setStatus("error");
    }
  }, []);

  // Debounced autosave: 800ms after the last edit.
  useEffect(() => {
    if (status !== "dirty" || review) return;
    const t = setTimeout(() => save(r), 800);
    return () => clearTimeout(t);
  }, [r, status, save, review]);

  async function checkMatch() {
    if (!goalId) return;
    if (status === "dirty" || status === "error") await save(r);
    setMatch({ state: "loading" });
    try {
      const x = await fetch(`/api/resume/match?goalId=${encodeURIComponent(goalId)}`);
      if (!x.ok) throw new Error(String(x.status));
      const d = (await x.json()) as Partial<Match>;
      setMatch({ state: "done", m: { score: Math.round(Number(d.score) || 0), matched: d.matched ?? [], missing: d.missing ?? [] } });
    } catch {
      setMatch({ state: "error" });
    }
  }

  const statusText = {
    idle: "All changes saved",
    dirty: "Unsaved changes",
    saving: "Saving…",
    saved: `Saved${savedAt ? ` at ${savedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`,
    error: "Not saved. Check the connection.",
  }[status];

  return (
    <div className="resume-page">
      <QaThrow />
      <div className="no-print">
        <h1>Resume</h1>
        <p className="lede">
          One plain, single-column resume that applicant tracking systems can read. It saves as you type;
          match it against a job goal to see which of the job&apos;s keywords it covers.
        </p>
      </div>

      {loaded === "loading" && <p className="status no-print" aria-busy="true">Loading your resume…</p>}
      {loaded === "error" && (
        <div className="error-box no-print" role="alert">
          <p>Could not load your resume. The server may still be starting.</p>
          <button className="btn" onClick={load}>Retry</button>
        </div>
      )}

      {loaded === "ok" && review && (
        <div className="import-review no-print" role="region" aria-label="Imported resume" data-testid="import-review">
          <strong>Check everything before saving</strong>
          <p>We filled the editor from your file. Read each section, fix anything we got wrong, then save.{review.replaces ? " Saving replaces your current resume; tailored versions are not touched." : ""}</p>
          {review.warnings.length > 0 && <ul>{review.warnings.slice(0, 6).map((w, i) => <li key={i}>{w}</li>)}</ul>}
          <div className="row">
            <button type="button" className="btn primary" data-testid="resume-import-save" onClick={async () => { await save(r); setReview(null); }}>Save as my resume</button>
            <button type="button" className="btn" data-testid="resume-import-discard" onClick={() => { setR(review.prev); setSkillsText(review.prevSkills); setReview(null); setStatus("idle"); }}>Discard</button>
          </div>
        </div>
      )}
      {loaded === "ok" && !review && !hasContent(r) && !scratch ? (
        <section className="panel start-resume no-print" aria-labelledby="start-h">
          <h2 id="start-h">Start with the resume you already have</h2>
          <ResumeImport onDraft={onDraft} big />
          <button type="button" className="btn ghost" onClick={() => setScratch(true)} data-testid="resume-scratch">Start from scratch</button>
        </section>
      ) : loaded === "ok" && !review && (
        <details className="more import-more no-print">
          <summary>Import from a file</summary>
          <ResumeImport onDraft={onDraft} />
        </details>
      )}

      {loaded === "ok" && !review && (
        <ResumeTailor preselectGoal={params.goal} appId={params.app}
          beforeStart={async () => { if (status === "dirty" || status === "error") await save(r); }}
          onOpen={(v) => openVersion(v)} onPrint={(v) => openVersion(v, true)} />
      )}

      {loaded === "ok" && (
        <div className="resume-layout">
          <form className="resume-editor no-print" onSubmit={(e) => e.preventDefault()} aria-label="Edit resume">
            <section className="r-section" aria-labelledby="r-basics">
              <h2 id="r-basics">Basics</h2>
              <Field label="Full name" value={r.name} onChange={(name) => update({ name })} testid="resume-name" autoComplete="name" />
              <Field label="Headline" value={r.headline} onChange={(headline) => update({ headline })} placeholder="Pastry cook moving into food styling" />
              <div className="grid-2">
                <Field label="Email" type="email" value={r.email} onChange={(email) => update({ email })} autoComplete="email" />
                <Field label="Phone" type="tel" value={r.phone} onChange={(phone) => update({ phone })} autoComplete="tel" />
              </div>
              <Field label="Location" value={r.location} onChange={(location) => update({ location })} placeholder="City, Country" />
              <fieldset className="bullets">
                <legend>Links</legend>
                {r.links.map((l, i) => (
                  <div key={i} className="link-row">
                    <input aria-label={`Link ${i + 1} label`} placeholder="Portfolio" value={l.label}
                      onChange={(e) => update({ links: r.links.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                    <span className="link-url">
                      <CheckedInput aria-label={`Link ${i + 1} URL`} type="url" placeholder="https://" value={l.url}
                        onChange={(v) => update({ links: r.links.map((x, k) => (k === i ? { ...x, url: v } : x)) })} />
                    </span>
                    <button type="button" className="icon-btn danger" aria-label={`Remove link ${i + 1}`} onClick={() => remove(l.label || "link", { links: r.links.filter((_, k) => k !== i) })}><X size={18} aria-hidden="true" /></button>
                  </div>
                ))}
                <button type="button" className="btn add" onClick={() => update({ links: [...r.links, { label: "", url: "" }] })}><Plus size={16} aria-hidden="true" /> Add link</button>
              </fieldset>
            </section>

            <section className="r-section" aria-labelledby="r-summary">
              <h2 id="r-summary">Summary</h2>
              <label className="field">
                <span>Two or three sentences</span>
                <textarea rows={4} value={r.summary} onChange={(e) => update({ summary: e.target.value })} />
              </label>
            </section>

            <section className="r-section" aria-labelledby="r-exp">
              <h2 id="r-exp">Experience</h2>
              {r.experience.map((e, i) => {
                const set = (p: Partial<Entry>) => update({ experience: r.experience.map((x, k) => (k === i ? { ...x, ...p } : x)) });
                const label = e.title || e.company || `experience ${i + 1}`;
                return (
                  <div key={i} className="entry" data-testid="resume-experience">
                    <EntryTools i={i} n={r.experience.length} label={label}
                      onMove={(d) => update({ experience: move(r.experience, i, d) })}
                      onRemove={() => remove(label, { experience: r.experience.filter((_, k) => k !== i) })} />
                    <div className="grid-2">
                      <Field label="Job title" value={e.title} onChange={(title) => set({ title })} testid="resume-exp-title" />
                      <Field label="Company" value={e.company} onChange={(company) => set({ company })} testid="resume-exp-company" />
                    </div>
                    <Field label="Location" value={e.location} onChange={(location) => set({ location })} />
                    <div className="grid-2">
                      <Field label="Start" value={e.start} onChange={(start) => set({ start })} placeholder="Mar 2022" />
                      <Field label="End" value={e.end} onChange={(end) => set({ end })} placeholder="Present" />
                    </div>
                    <Bullets items={e.bullets} label={label} onChange={(bullets) => set({ bullets })} />
                  </div>
                );
              })}
              <button type="button" className="btn add" data-testid="resume-add-experience" onClick={() => update({ experience: [...r.experience, newEntry()] })}><Plus size={16} aria-hidden="true" /> Add experience</button>
            </section>

            <section className="r-section" aria-labelledby="r-edu">
              <h2 id="r-edu">Education</h2>
              {r.education.map((e, i) => {
                const set = (p: Partial<Edu>) => update({ education: r.education.map((x, k) => (k === i ? { ...x, ...p } : x)) });
                const label = e.school || `education ${i + 1}`;
                return (
                  <div key={i} className="entry">
                    <EntryTools i={i} n={r.education.length} label={label}
                      onMove={(d) => update({ education: move(r.education, i, d) })}
                      onRemove={() => remove(label, { education: r.education.filter((_, k) => k !== i) })} />
                    <div className="grid-2">
                      <Field label="School" value={e.school} onChange={(school) => set({ school })} />
                      <Field label="Degree or course" value={e.degree} onChange={(degree) => set({ degree })} />
                    </div>
                    <div className="grid-2">
                      <Field label="Start" value={e.start} onChange={(start) => set({ start })} />
                      <Field label="End" value={e.end} onChange={(end) => set({ end })} />
                    </div>
                    <label className="field"><span>Details</span>
                      <textarea rows={2} value={e.details} onChange={(ev) => set({ details: ev.target.value })} />
                    </label>
                  </div>
                );
              })}
              <button type="button" className="btn add" onClick={() => update({ education: [...r.education, newEdu()] })}><Plus size={16} aria-hidden="true" /> Add education</button>
            </section>

            <section className="r-section" aria-labelledby="r-skills">
              <h2 id="r-skills">Skills</h2>
              <label className="field">
                <span>Separate with commas</span>
                <textarea rows={3} value={skillsText} placeholder="Knife skills, food costing, Spanish (B2)"
                  onChange={(e) => {
                    setSkillsText(e.target.value);
                    update({ skills: e.target.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean) });
                  }} />
              </label>
            </section>

            <section className="r-section" aria-labelledby="r-proj">
              <h2 id="r-proj">Projects</h2>
              {r.projects.map((p, i) => {
                const set = (q: Partial<Project>) => update({ projects: r.projects.map((x, k) => (k === i ? { ...x, ...q } : x)) });
                const label = p.name || `project ${i + 1}`;
                return (
                  <div key={i} className="entry">
                    <EntryTools i={i} n={r.projects.length} label={label}
                      onMove={(d) => update({ projects: move(r.projects, i, d) })}
                      onRemove={() => remove(label, { projects: r.projects.filter((_, k) => k !== i) })} />
                    <div className="grid-2">
                      <Field label="Project name" value={p.name} onChange={(name) => set({ name })} />
                      <Field label="Link" type="url" value={p.url} onChange={(url) => set({ url })} placeholder="https://" />
                    </div>
                    <Bullets items={p.bullets} label={label} onChange={(bullets) => set({ bullets })} />
                  </div>
                );
              })}
              <button type="button" className="btn add" onClick={() => update({ projects: [...r.projects, newProject()] })}><Plus size={16} aria-hidden="true" /> Add project</button>
            </section>
          </form>

          <aside className="resume-side" aria-label="Preview and tools">
            <div className="resume-toolbar no-print">
              <span className="save-status" data-state={status} data-testid="resume-save-status" role="status">{review ? "Imported, not saved yet" : statusText}</span>
              {status === "error" && <button type="button" className="btn" onClick={() => save(r)}>Retry</button>}
              <button type="button" className="btn primary" data-testid="resume-print" onClick={() => window.print()}><Download size={16} aria-hidden="true" /> {viewing ? "Download this version" : "Download PDF"}</button>
            </div>
            <span id="resume-preview-top" />
            {viewErr && <p className="error no-print" role="alert">{viewErr}</p>}
            {viewing && (
              <div className="viewing no-print" role="status" data-testid="viewing-version">
                <span>Showing tailored version <strong>{viewing.v.name}</strong>. Edits on the left change your main resume, not this version.</span>
                <button type="button" className="btn" onClick={() => setViewing(null)}>Back to my resume</button>
              </div>
            )}
            <Preview r={viewing ? viewing.resume : r} />

            <section className="panel match no-print" aria-labelledby="match-h">
              <h2 id="match-h">Match to a job goal</h2>
              {goals === null ? (
                <p className="status" aria-busy="true">Loading goals…</p>
              ) : goals.length === 0 ? (
                <p className="status">No job goals yet. <Link href="/">Create one from a job description</Link> under More options on the home page.</p>
              ) : (
                <>
                  <div className="match-row">
                    <label className="field">
                      <span>Job goal</span>
                      <select value={goalId} onChange={(e) => { setGoalId(e.target.value); setMatch({ state: "idle" }); }} data-testid="resume-match-goal">
                        {goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
                      </select>
                    </label>
                    <button type="button" className="btn" onClick={checkMatch} disabled={match.state === "loading" || !goalId} data-testid="resume-match-btn">
                      {match.state === "loading" ? "Checking…" : "Check match"}
                    </button>
                  </div>
                  <div aria-live="polite">
                    {match.state === "error" && <p className="error" role="alert">Could not compute a match for this goal.</p>}
                    {match.state === "done" && (
                      <div className="match-result">
                        <p className="match-score" data-testid="resume-match-score" style={{ "--s": match.m.score } as React.CSSProperties}>
                          <strong>{match.m.score}</strong><span>/ 100 keyword match</span>
                        </p>
                        {match.m.matched.length > 0 && (
                          <><h3>Already on your resume</h3><ul className="kw kw-ok">{match.m.matched.map((k) => <li key={k}>{k}</li>)}</ul></>
                        )}
                        {match.m.missing.length > 0 && (
                          <><h3>Missing, if true for you</h3><ul className="kw kw-miss">{match.m.missing.map((k) => <li key={k}>{k}</li>)}</ul></>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </section>
          </aside>
        </div>
      )}
      {undo && (
        <div className="toast no-print" role="status" data-testid="undo-toast">
          <span>Removed {undo.label}.</span>
          <button type="button" className="btn" onClick={() => { setStatus("dirty"); setR(undo.prev); setUndo(null); }} data-testid="undo-btn">Undo</button>
        </div>
      )}
    </div>
  );
}
