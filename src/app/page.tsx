"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ContentType, Level } from "@/lib/types";

interface GoalRow { id: string; title: string; level: string; itemCount: number; lastRunStatus: string | null }

const EXAMPLES = [
  "Bake sourdough bread",
  "Understand the French Revolution",
  "Play guitar chords",
  "Personal finance basics",
  "Learn Python",
  "Conversational Spanish",
];

const FORMATS: { value: ContentType; label: string }[] = [
  { value: "paper", label: "Papers" },
  { value: "video", label: "Videos" },
  { value: "article", label: "Articles" },
  { value: "news", label: "News" },
  { value: "resource", label: "Curated lists" },
];

export default function Home() {
  const router = useRouter();
  const [goals, setGoals] = useState<GoalRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [title, setTitle] = useState("");
  const [level, setLevel] = useState<Level>("beginner");
  const [minutes, setMinutes] = useState(20);
  const [formats, setFormats] = useState<ContentType[]>(FORMATS.map((f) => f.value));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"topic" | "job">("topic");
  const [jobText, setJobText] = useState("");

  async function createFromJob(e: React.FormEvent) {
    e.preventDefault();
    const text = jobText.trim();
    if (text.length < 50) { setError("Paste at least 50 characters of the job description."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/goals/from-job", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobText: text, level, minutesPerDay: minutes }),
      });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (r.ok && d.id) { router.push(`/goals/${d.id}`); return; }
      setError(r.status === 404 ? "This server does not support job goals yet." : d.error ?? "Could not create a goal from this job description.");
    } catch {
      setError("Could not reach the server. Is it running?");
    }
    setBusy(false);
  }

  const shared = (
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
  );

  const load = useCallback(() => {
    setLoadError(false);
    setGoals(null);
    fetch("/api/goals")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { goals: GoalRow[] }) => setGoals(d.goals))
      .catch(() => setLoadError(true));
  }, []);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!formats.length) { setError("Pick at least one format."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/goals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, level, minutesPerDay: minutes, formats }),
      });
      const d = (await r.json()) as { id?: string; error?: string };
      if (r.ok && d.id) { router.push(`/goals/${d.id}`); return; }
      setError(d.error ?? "Could not save this goal. Check the fields and try again.");
    } catch {
      setError("Could not reach the server. Is it running?");
    }
    setBusy(false);
  }

  const toggle = (f: ContentType) => setFormats((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));

  return (
    <>
      <h1 className="hero">What do you want to <em>learn</em>?</h1>
      <p className="lede">
        Bread, battles, chords or code. Name it once: research gathers articles, videos, papers and guides,
        then each session walks you through a few short cards and stops on purpose.
      </p>

      <div className="seg" role="group" aria-label="How to start">
        <button type="button" aria-pressed={mode === "topic"} data-testid="mode-topic" onClick={() => { setMode("topic"); setError(""); }}>Name a topic</button>
        <button type="button" aria-pressed={mode === "job"} data-testid="mode-job" onClick={() => { setMode("job"); setError(""); }}>Learn for a job</button>
      </div>

      {mode === "job" ? (
        <form className="composer" onSubmit={createFromJob} aria-label="New goal from a job description">
          <label className="field">
            <span>Job description</span>
            <textarea data-testid="job-text-input" value={jobText} onChange={(e) => setJobText(e.target.value)}
              required minLength={50} maxLength={20000} rows={9}
              placeholder="Paste the full posting: responsibilities, required skills, nice-to-haves." />
          </label>
          <p className="hint">
            Research turns the job&apos;s required skills into topics, plus interview questions to practice.
            <span className="folio"> {jobText.trim().length.toLocaleString("en-US")} / 20,000</span>
          </p>
          {shared}
          {error && <p className="error" role="alert">{error}</p>}
          <div>
            <button className="primary" type="submit" data-testid="create-job-goal" disabled={busy}>
              {busy ? "Reading the job…" : "Build goal from job"}
            </button>
          </div>
        </form>
      ) : (
      <form className="composer" onSubmit={create} aria-label="New goal">
        <label className="field">
          <span>Goal</span>
          <input className="title-input" data-testid="goal-title-input" value={title} onChange={(e) => setTitle(e.target.value)}
            required minLength={3} maxLength={200} placeholder="Something you have always meant to learn" />
        </label>
        <div className="chips" role="group" aria-label="Start from an example">
          {EXAMPLES.map((ex) => (
            <button key={ex} type="button" className="chip" aria-pressed={title === ex} onClick={() => setTitle(ex)}>{ex}</button>
          ))}
        </div>
        {shared}
        <fieldset className="formats">
          <legend>Formats to include</legend>
          <div className="options">
            {FORMATS.map((f) => (
              <label key={f.value}>
                <input type="checkbox" data-testid={`format-${f.value}`} checked={formats.includes(f.value)} onChange={() => toggle(f.value)} />
                {f.label}
              </label>
            ))}
          </div>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div>
          <button className="primary" type="submit" data-testid="create-goal" disabled={busy}>
            {busy ? "Saving goal…" : "Save goal"}
          </button>
        </div>
      </form>
      )}

      <section className="section" aria-labelledby="shelf-h">
        <div className="section-head">
          <h2 id="shelf-h">Your goals</h2>
          {goals && goals.length > 0 && <span className="folio">{String(goals.length).padStart(2, "0")}</span>}
        </div>
        {loadError ? (
          <div className="error-box" role="alert">
            <p>Could not load your goals. Check that the database is up.</p>
            <button onClick={load}>Retry</button>
          </div>
        ) : goals === null ? (
          <p className="status" aria-busy="true">Loading goals…</p>
        ) : goals.length === 0 ? (
          <p className="status">No goals yet. The first one you save will appear here.</p>
        ) : (
          <ul className="shelf" data-testid="goal-list">
            {goals.map((g) => (
              <li key={g.id} data-testid="goal-item">
                <Link href={`/goals/${g.id}`}>
                  <span className="shelf-title">{g.title}</span>
                  <span className="cite">
                    <span>{g.level}</span>
                    <span>{g.itemCount} {g.itemCount === 1 ? "item" : "items"}</span>
                    <span>{g.lastRunStatus ? `research ${g.lastRunStatus}` : "not researched yet"}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
