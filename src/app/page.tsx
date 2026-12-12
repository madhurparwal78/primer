"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Briefcase, ChevronRight, Compass, Loader2, MessagesSquare, SlidersHorizontal } from "lucide-react";
import type { ContentType, Level } from "@/lib/types";
import { clean } from "@/components/text";
import { friendlyError, plural } from "@/components/format";
import { GoalMenu } from "@/components/goal-menu";
import { Dashboard } from "@/components/dashboard";
import { PageGuide } from "@/components/page-guide";

interface GoalRow { id: string; title: string; level: string; itemCount: number; lastRunStatus: string | null }

const EXAMPLES = [
  "Bake sourdough bread",
  "Understand the French Revolution",
  "Play guitar chords",
  "Personal finance basics",
  "Learn Python",
  "How black holes form",
];
const FORMATS: { value: ContentType; label: string }[] = [
  { value: "article", label: "Articles" },
  { value: "video", label: "Videos" },
  { value: "paper", label: "Papers" },
  { value: "news", label: "News" },
  { value: "resource", label: "Curated lists" },
];

type Mode = "topic" | "job" | "prep";
const MODES: { value: Mode; label: string; icon: React.ReactNode }[] = [
  { value: "topic", label: "Learn a topic", icon: <Compass size={16} aria-hidden="true" /> },
  { value: "job", label: "Learn for a job", icon: <Briefcase size={16} aria-hidden="true" /> },
  { value: "prep", label: "Prepare for an interview", icon: <MessagesSquare size={16} aria-hidden="true" /> },
];
const HEAD: Record<Mode, [string, string]> = {
  topic: ["What do you want to learn?", "Name anything. Primer finds the best material, turns it into short cards, and stops when you have had enough."],
  job: ["Learn for a job", "Paste a job posting. Research turns its required skills into topics, plus interview questions to practice."],
  prep: ["Prepare for an interview", "You get topics to study and the questions they are likely to ask, each with an answer outline built from your own resume."],
};

/** Minutes field text → 5-240 (empty or junk → the default 15). */
const toMinutes = (s: string) => { const n = Math.round(Number(s)); return s.trim() && Number.isFinite(n) ? Math.min(240, Math.max(5, n)) : 15; };

export default function Home() {
  const router = useRouter();
  const [notice, setNotice] = useState("");
  // A goal deleted from its own page lands here with ?notice=; show it once and clean the URL.
  useEffect(() => {
    const n = new URLSearchParams(location.search).get("notice");
    if (n) { setNotice(n.slice(0, 200)); history.replaceState(null, "", "/"); }
  }, []);
  const [goals, setGoals] = useState<GoalRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [title, setTitle] = useState("");
  const [level, setLevel] = useState<Level>("beginner");
  const [minutes, setMinutes] = useState("15");
  const [formats, setFormats] = useState<ContentType[]>(FORMATS.map((f) => f.value));
  const [jobText, setJobText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "goal" | "job" | "prep">("");
  const [mode, setMode] = useState<Mode>("topic");
  const [prepJob, setPrepJob] = useState("");
  const [useSaved, setUseSaved] = useState(true);
  const [prepResume, setPrepResume] = useState("");
  const [savedResume, setSavedResume] = useState<boolean | null>(null);
  useEffect(() => {
    if (mode !== "prep" || savedResume !== null) return;
    fetch("/api/resume").then((r) => (r.ok ? r.json() : null)).then((d: { resume?: { name?: string; experience?: unknown[]; summary?: string } | null } | null) => {
      const has = !!d?.resume && (!!d.resume.experience?.length || !!d.resume.summary?.trim());
      setSavedResume(has);
      if (!has) setUseSaved(false);
    }).catch(() => setSavedResume(false));
  }, [mode, savedResume]);

  const load = useCallback(() => {
    setLoadError(false);
    fetch("/api/goals")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { goals: GoalRow[] }) => setGoals(d.goals))
      .catch(() => setLoadError(true));
  }, []);
  useEffect(load, [load]);

  async function post(url: string, body: unknown, kind: "goal" | "job" | "prep") {
    setBusy(kind);
    setError("");
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = (await r.json().catch(() => ({}))) as { id?: string; goalId?: string; error?: string };
      const id = d.id ?? d.goalId;
      if (r.ok && id) { router.push(`/goals/${id}`); return; }
      if (r.status === 429) { setError(friendlyError(d.error, "You have reached today's limit. Try again tomorrow.")); setBusy(""); return; }
      setError(friendlyError(d.error, "That did not work. Check the text and try again."));
    } catch {
      setError("Could not reach the server. Is it running?");
    }
    setBusy("");
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    post("/api/goals", { title: title.trim(), level, minutesPerDay: toMinutes(minutes), formats: formats.length ? formats : FORMATS.map((f) => f.value), autoResearch: true }, "goal");
  }
  function createFromJob(e: React.FormEvent) {
    e.preventDefault();
    post("/api/goals/from-job", { jobText: jobText.trim(), level, minutesPerDay: toMinutes(minutes) }, "job");
  }
  function createPrep(e: React.FormEvent) {
    e.preventDefault();
    const jt = prepJob.trim();
    const rt = prepResume.trim();
    if (!jt && !useSaved && !rt) { setError("Paste a job description, a resume, or both."); return; }
    if (jt && jt.length < 50) { setError("The job description needs at least 50 characters, or leave it empty."); return; }
    if (!useSaved && rt && rt.length < 50) { setError("The resume text needs at least 50 characters, or leave it empty."); return; }
    post("/api/interview-prep", { ...(jt ? { jobText: jt } : {}), ...(useSaved ? { resume: "saved" } : rt ? { resume: { text: rt } } : {}), level }, "prep");
  }
  const toggle = (f: ContentType) => setFormats((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));

  return (
    <div className="home">
      <section className="ask" aria-labelledby="ask-h">
        <div className="modes" role="group" aria-label="Start mode">
          {MODES.map((m) => (
            <button key={m.value} type="button" className="mode" aria-pressed={mode === m.value} data-testid={`mode-${m.value}`}
              onClick={() => { setMode(m.value); setError(""); }}>{m.icon}<span>{m.label}</span></button>
          ))}
        </div>
        <h1 id="ask-h" className="ask-title">{HEAD[mode][0]}</h1>
        <p className="ask-sub">{HEAD[mode][1]}</p>
        <PageGuide page="home" />

        {mode === "topic" && (
          <>
            <form className="ask-form" onSubmit={create}>
              <label htmlFor="goal-title" className="sr-only">What do you want to learn?</label>
              <input id="goal-title" className="ask-input" data-testid="goal-title-input" value={title} autoComplete="off" enterKeyHint="go"
                onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={200} placeholder="Bread, battles, chords or code…"
                title="At least 3 characters" />
              <button className="ask-go" type="submit" data-testid="create-goal" disabled={busy !== ""} aria-label="Start learning">
                {busy === "goal" ? <Loader2 size={22} className="spin" aria-hidden="true" /> : <ArrowRight size={22} aria-hidden="true" />}
              </button>
            </form>
            <div className="chips" role="group" aria-label="Try an example">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" className="chip" aria-pressed={title === ex} onClick={() => setTitle(ex)}>{ex}</button>
              ))}
            </div>
          </>
        )}

        {mode === "job" && (
          <form className="job" onSubmit={createFromJob} aria-label="Learn for a job">
            <label className="field" htmlFor="job-text"><span>Job description</span></label>
            <textarea id="job-text" data-testid="job-text-input" value={jobText} onChange={(e) => setJobText(e.target.value)}
              rows={7} required minLength={50} maxLength={20000} title="At least 50 characters" placeholder="Responsibilities, required skills, nice-to-haves…" />
            <div className="row">
              <span className="meta">{jobText.trim().length.toLocaleString("en-US")} / 20,000</span>
              <button className="btn primary" type="submit" data-testid="create-job-goal" disabled={busy !== ""}>
                {busy === "job" ? "Reading the job…" : "Build from job"}
              </button>
            </div>
          </form>
        )}

        {mode === "prep" && (
          <form className="job prep" onSubmit={createPrep} aria-label="Prepare for an interview">
            <label className="field" htmlFor="prep-job"><span>Job description <span className="muted">(optional with a resume)</span></span></label>
            <textarea id="prep-job" data-testid="prep-job-text" value={prepJob} onChange={(e) => setPrepJob(e.target.value)}
              rows={6} maxLength={20000} placeholder="Paste the posting: responsibilities, required skills…" />
            <label className="toggle prep-toggle">
              <input type="checkbox" data-testid="prep-use-resume" checked={useSaved} onChange={(e) => setUseSaved(e.target.checked)} />
              <span>Use my saved resume</span>
            </label>
            {useSaved && savedResume === false && (
              <p className="meta">Your saved resume is empty. <Link href="/resume">Fill it in</Link>, or untick this and paste one.</p>
            )}
            {!useSaved && (
              <>
                <label className="field" htmlFor="prep-resume"><span>Resume text <span className="muted">(optional with a job description)</span></span></label>
                <textarea id="prep-resume" data-testid="prep-resume-text" value={prepResume} onChange={(e) => setPrepResume(e.target.value)}
                  rows={6} maxLength={20000} placeholder="Paste your resume as plain text" />
              </>
            )}
            <div className="row">
              <span className="meta">Questions about your past use only what your resume says.</span>
              <button className="btn primary" type="submit" data-testid="create-prep" disabled={busy !== ""}>
                {busy === "prep" ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Starting…</> : "Prepare me"}
              </button>
            </div>
          </form>
        )}
        {error && <p className="error" role="alert">{error}</p>}

        <details className="more">
          <summary><SlidersHorizontal size={16} aria-hidden="true" /> More options</summary>
          <div className="more-body">
            <div className="grid-2">
              <label className="field">
                <span>Your level</span>
                <select data-testid="goal-level" value={level} onChange={(e) => setLevel(e.target.value as Level)}>
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                </select>
              </label>
              <label className="field">
                <span>Minutes per day</span>
                <input data-testid="goal-minutes" type="number" inputMode="numeric" min={5} max={240} value={minutes}
                  onChange={(e) => setMinutes(e.target.value)} onBlur={() => setMinutes(String(toMinutes(minutes)))} required />
              </label>
            </div>
            {mode === "topic" && (
              <fieldset className="formats">
                <legend>Include <span className="muted">({formats.length === 0 || formats.length === FORMATS.length ? "all formats" : plural(formats.length, "format")})</span></legend>
                {FORMATS.map((f) => (
                  <label key={f.value} className="toggle">
                    <input type="checkbox" data-testid={`format-${f.value}`} checked={formats.includes(f.value)} onChange={() => toggle(f.value)} />
                    <span>{f.label}</span>
                  </label>
                ))}
              </fieldset>
            )}

          </div>
        </details>
      </section>

      <section className="today" aria-labelledby="today-h">
        <h2 id="today-h" className="section-title">Today</h2>
        {notice && <p className="notice" role="status" data-testid="home-notice">{notice}</p>}
        <Dashboard />
      </section>

      <details className="goals all-goals" data-testid="all-goals">
        <summary><span className="section-title">All goals</span>{goals && <span className="meta">{goals.length}</span>}</summary>
        {loadError ? (
          <div className="error-box" role="alert">
            <p>Could not load your goals. Check that the database is up.</p>
            <button className="btn" onClick={load}>Retry</button>
          </div>
        ) : goals === null ? (
          <ul className="goal-list" aria-busy="true">{[0, 1, 2].map((i) => <li key={i} className="skeleton goal-skel" />)}</ul>
        ) : goals.length === 0 ? (
          <p className="muted">Nothing yet. What you start above shows up here.</p>
        ) : (
          <ul className="goal-list" data-testid="goal-list">
            {goals.map((g) => (
              <li key={g.id} data-testid="goal-item" className="goal-li">
                <Link href={`/goals/${g.id}`} className="goal-row">
                  <span className="goal-row-title">{clean(g.title)}</span>
                  <span className="meta">
                    {g.lastRunStatus === "running" || g.lastRunStatus === "queued" ? "Preparing" : plural(g.itemCount, "card")}
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </Link>
                <GoalMenu goalId={g.id} title={clean(g.title)} onDone={(_, message) => { setNotice(message); load(); }} />
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
