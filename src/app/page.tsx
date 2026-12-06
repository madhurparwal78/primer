"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Briefcase, ChevronRight, Loader2, SlidersHorizontal } from "lucide-react";
import type { ContentType, Level } from "@/lib/types";
import { clean } from "@/components/text";
import { friendlyError, plural } from "@/components/format";
import { GoalMenu } from "@/components/goal-menu";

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
  const [minutes, setMinutes] = useState(15);
  const [formats, setFormats] = useState<ContentType[]>(FORMATS.map((f) => f.value));
  const [jobText, setJobText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "goal" | "job">("");

  const load = useCallback(() => {
    setLoadError(false);
    fetch("/api/goals")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { goals: GoalRow[] }) => setGoals(d.goals))
      .catch(() => setLoadError(true));
  }, []);
  useEffect(load, [load]);

  async function post(url: string, body: unknown, kind: "goal" | "job") {
    setBusy(kind);
    setError("");
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (r.ok && d.id) { router.push(`/goals/${d.id}`); return; }
      setError(friendlyError(d.error, "That did not work. Check the text and try again."));
    } catch {
      setError("Could not reach the server. Is it running?");
    }
    setBusy("");
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    post("/api/goals", { title: title.trim(), level, minutesPerDay: Math.min(240, Math.max(5, Math.round(minutes) || 15)), formats: formats.length ? formats : FORMATS.map((f) => f.value), autoResearch: true }, "goal");
  }
  function createFromJob(e: React.FormEvent) {
    e.preventDefault();
    post("/api/goals/from-job", { jobText: jobText.trim(), level, minutesPerDay: Math.min(240, Math.max(5, Math.round(minutes) || 15)) }, "job");
  }
  const toggle = (f: ContentType) => setFormats((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));

  return (
    <div className="home">
      <section className="ask" aria-labelledby="ask-h">
        <h1 id="ask-h" className="ask-title">What do you want to learn?</h1>
        <p className="ask-sub">Name anything. Primer finds the best material, turns it into short cards, and stops when you have had enough.</p>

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
                  onChange={(e) => setMinutes(Number(e.target.value))} required />
              </label>
            </div>
            <fieldset className="formats">
              <legend>Include <span className="muted">({formats.length === 0 || formats.length === FORMATS.length ? "all formats" : plural(formats.length, "format")})</span></legend>
              {FORMATS.map((f) => (
                <label key={f.value} className="toggle">
                  <input type="checkbox" data-testid={`format-${f.value}`} checked={formats.includes(f.value)} onChange={() => toggle(f.value)} />
                  <span>{f.label}</span>
                </label>
              ))}
            </fieldset>

            <form className="job" onSubmit={createFromJob} aria-labelledby="job-h">
              <h2 id="job-h"><Briefcase size={18} aria-hidden="true" /> Learn for a job</h2>
              <p className="muted">Paste a job posting. Research turns its required skills into topics, plus interview questions to practice.</p>
              <label className="sr-only" htmlFor="job-text">Job description</label>
              <textarea id="job-text" data-testid="job-text-input" value={jobText} onChange={(e) => setJobText(e.target.value)}
                rows={6} required minLength={50} maxLength={20000} title="At least 50 characters" placeholder="Responsibilities, required skills, nice-to-haves…" />
              <div className="row">
                <span className="meta">{jobText.trim().length.toLocaleString("en-US")} / 20,000</span>
                <button className="btn" type="submit" data-testid="create-job-goal" disabled={busy !== ""}>
                  {busy === "job" ? "Reading the job…" : "Build from job"}
                </button>
              </div>
            </form>
          </div>
        </details>
      </section>

      <section className="goals" aria-labelledby="goals-h">
        <h2 id="goals-h" className="section-title">Continue</h2>
        {notice && <p className="notice" role="status" data-testid="home-notice">{notice}</p>}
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
      </section>
    </div>
  );
}
