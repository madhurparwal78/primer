"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { FeedCandidate } from "@/lib/types";

interface Run {
  id: string; status: string; mode: string | null; items_added: number; items_linked: number;
  llm_calls: number; input_tokens: number; output_tokens: number; error: string | null;
  trace?: unknown;
  progress?: Progress | null;
  created_at?: string; started_at?: string | null; finished_at?: string | null;
}
interface Progress {
  stage: string; message?: string; done?: number; total?: number;
  fetched?: Record<string, number>; llmCalls?: number; llmBudget?: number; round?: number; updatedAt?: string;
}

const STAGES: [string, string][] = [
  ["planning", "Planning"], ["library", "Checking library"], ["fetching", "Searching sources"],
  ["reading", "Reading pages"], ["summarizing", "Summarizing"], ["reflecting", "Reflecting"],
  ["saving", "Saving"], ["done", "Done"],
];
const SOURCE_LABEL: Record<string, string> = { arxiv: "arXiv", hn: "HN", searxng: "SearXNG", youtube: "YouTube", curated: "Curated" };
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function ResearchProgress({ run }: { run: Run }) {
  const p = run.progress;
  const busy = active(run.status);
  const stage = p?.stage ?? (run.status === "queued" ? "queued" : run.status === "failed" ? "failed" : busy ? "planning" : "done");
  const [now, setNow] = useState(() => Date.now());
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => { setSeen((s) => (s.has(stage) ? s : new Set(s).add(stage))); }, [stage]);

  const showReflect = (p?.round ?? 1) > 1 || seen.has("reflecting");
  const steps = STAGES.filter(([k]) => k !== "reflecting" || showReflect);
  const cur = steps.findIndex(([k]) => k === stage);
  const failedAt = stage === "failed" ? Math.max(0, ...[...seen].map((k) => steps.findIndex(([s]) => s === k))) : -1;
  const libraryOnly = run.mode === "library" && stage === "done";
  const start = Date.parse(run.started_at ?? run.created_at ?? "");
  const end = run.finished_at ? Date.parse(run.finished_at) : busy ? now : NaN;
  const elapsed = Number.isFinite(start) && Number.isFinite(end) ? clock(end - start) : null;
  const determinate = typeof p?.done === "number" && typeof p?.total === "number" && p.total > 0;
  const pct = determinate ? Math.min(100, Math.round(((p!.done as number) / (p!.total as number)) * 100)) : 0;
  const fetched = Object.entries(p?.fetched ?? {}).filter(([, n]) => typeof n === "number");
  const label = stage === "queued" ? "Queued" : stage === "failed" ? "Failed" : STAGES.find(([k]) => k === stage)?.[1] ?? stage;

  return (
    <div className="progress" data-testid="research-progress" data-stage={stage}>
      <p className="sr-only" aria-live="polite">Research stage: {label}</p>
      <div className="progress-top">
        <span className="progress-stage">{label}</span>
        {elapsed && <span className="folio" aria-label={`Elapsed ${elapsed}`}>{elapsed}</span>}
      </div>
      {busy && (
        <div className={determinate ? "bar-track" : "bar-track indeterminate"} role="progressbar" aria-label="Research progress"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={determinate ? pct : undefined}
          aria-valuetext={determinate ? `${p!.done} of ${p!.total}` : "Working"}>
          <i style={determinate ? { width: `${pct}%` } : undefined} />
        </div>
      )}
      {(p?.message || stage === "queued") && (
        <p className="progress-msg">
          {p?.message || "Waiting for the worker to pick this up."}
          {determinate && <span className="folio"> ({p!.done} / {p!.total})</span>}
        </p>
      )}
      <ol className="stepper">
        {steps.map(([k, name], i) => {
          const state = stage === "failed"
            ? (i < failedAt ? "complete" : i === failedAt ? "failed" : "pending")
            : libraryOnly && i > 1 && i < steps.length - 1 ? "skipped"
            : i < cur || (stage === "done" && i === cur) ? "complete"
            : i === cur ? "current" : "pending";
          return (
            <li key={k} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className="step-mark" aria-hidden="true">{state === "complete" ? "✓" : state === "failed" ? "✗" : state === "skipped" ? "–" : ""}</span>
              <span>{name}</span>
              <span className="sr-only">{state === "current" ? " (in progress)" : state === "complete" ? " (complete)" : state === "skipped" ? " (skipped)" : state === "failed" ? " (failed)" : ""}</span>
            </li>
          );
        })}
      </ol>
      {(fetched.length > 0 || typeof p?.llmCalls === "number") && (
        <p className="cite progress-counts">
          {fetched.map(([k, n]) => <span key={k}>{SOURCE_LABEL[k] ?? k} {n}</span>)}
          {typeof p?.llmCalls === "number" && (
            <span>AI calls used {p.llmCalls}{typeof p.llmBudget === "number" ? ` / ${p.llmBudget}` : ""}</span>
          )}
        </p>
      )}
    </div>
  );
}
interface GoalData {
  goal: { id: string; title: string; level: string; minutesPerDay: number; formats: string[]; topics: { name: string; order: number }[] };
  runs: Run[];
  counts: { items: number; quizzes: number; viewed: number };
  topicStats?: unknown;
}
interface TopicStat { name: string; order: number; items: number; viewed: number; mastery: number }

function readTopicStats(v: unknown): TopicStat[] {
  if (!Array.isArray(v)) return [];
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  return v
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string")
    .map((t) => ({ name: t.name as string, order: n(t.order), items: n(t.items), viewed: n(t.viewed), mastery: Math.min(1, Math.max(0, n(t.mastery))) }))
    .sort((a, b) => a.order - b.order);
}
interface Trace {
  rounds?: number; llmCalls?: number; budgetExhausted?: boolean; enriched?: number; fallback?: number;
  fetched: { source: string; n: number }[];
  coverage: { topic: string; n: number; before?: number }[];
}

const active = (s?: string) => s === "queued" || s === "running";
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const fmt = (n: number) => n.toLocaleString("en-US");

// research_runs.trace (ResearchTrace) is jsonb written by the worker: absent on old runs, read it leniently.
function readTrace(t: unknown): Trace | null {
  if (!t || typeof t !== "object") return null;
  const o = t as Record<string, unknown>;
  const numMap = (v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.entries(v).flatMap(([k, n]) => (num(n) !== undefined ? [[k, n as number] as const] : []))
      : [];
  const before = new Map(numMap(o.coverageBefore));
  const coverage = numMap(o.coverageAfter ?? o.coverage).map(([topic, n]) => ({ topic, n, before: before.get(topic) }));
  const fetched = numMap(o.fetched).map(([source, n]) => ({ source, n }));
  const trace: Trace = {
    rounds: num(o.rounds),
    llmCalls: num(o.llmCalls),
    budgetExhausted: typeof o.budgetExhausted === "boolean" ? o.budgetExhausted : undefined,
    enriched: num(o.enriched),
    fallback: num(o.fallback),
    fetched,
    coverage,
  };
  const empty = Object.values(trace).every((v) => v === undefined || (Array.isArray(v) && !v.length));
  return empty ? null : trace;
}

export default function GoalPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<GoalData | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [run, setRun] = useState<Run | null>(null);
  const [msg, setMsg] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ state: "idle" | "loading" | "error" } | { state: "done"; items: FeedCandidate[] }>({ state: "idle" });

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/goals/${id}`);
      if (r.status === 404) { setLoadState("missing"); return; }
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as GoalData;
      setData(d);
      setRun(d.runs[0] ?? null);
      setLoadState("ok");
    } catch {
      setLoadState((s) => (s === "ok" ? s : "error"));
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Poll the latest run every 2s while it is queued/running.
  useEffect(() => {
    if (!run || !active(run.status)) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/runs/${run.id}`).catch(() => null);
      if (!r?.ok) return;
      const next = (await r.json()) as Run;
      setRun(next);
      if (!active(next.status)) load();
    }, 2000);
    return () => clearInterval(t);
  }, [run, load]);

  async function research() {
    setMsg("");
    setRequesting(true);
    try {
      const r = await fetch(`/api/goals/${id}/research`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      const d = (await r.json()) as { runId?: string; error?: string };
      if (r.status === 202 && d.runId) {
        setRun({ id: d.runId, status: "queued", mode: null, items_added: 0, items_linked: 0, llm_calls: 0, input_tokens: 0, output_tokens: 0, error: null });
      } else if (r.status === 409) {
        setMsg(`A research run for this goal is already queued or running. ${d.error ?? ""}`);
      } else if (r.status === 429) {
        setMsg(`Research is rate limited. ${d.error ?? "Try again later."}`);
      } else {
        setMsg(d.error ?? "Research could not be started.");
      }
    } catch {
      setMsg("Could not reach the server.");
    }
    setRequesting(false);
  }

  async function runSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setSearch({ state: "loading" });
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(query)}&goalId=${id}`);
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as { items?: FeedCandidate[] };
      setSearch({ state: "done", items: d.items ?? [] });
    } catch {
      setSearch({ state: "error" });
    }
  }

  if (loadState === "loading") return <p className="status" aria-busy="true">Loading goal…</p>;
  if (loadState === "missing" || loadState === "error" || !data) {
    return (
      <div className="error-box" role="alert">
        <h1>{loadState === "missing" ? "Goal not found" : "Could not load this goal"}</h1>
        <p>{loadState === "missing" ? "It may have been deleted, or the link is wrong." : "The server or database did not answer."}</p>
        <div className="row">
          {loadState === "error" && <button onClick={() => { setLoadState("loading"); load(); }}>Retry</button>}
          <Link className="btn" href="/">All goals</Link>
        </div>
      </div>
    );
  }

  const { goal, counts } = data;
  const topics = [...(goal.topics ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const trace = run ? readTrace(run.trace) : null;
  const maxCov = trace ? Math.max(1, ...trace.coverage.map((c) => c.n)) : 1;
  const busy = active(run?.status);
  const stats = readTopicStats(data.topicStats);
  const overall = stats.length ? stats.reduce((s, t) => s + t.mastery, 0) / stats.length : 0;

  return (
    <>
      <title>{`${goal.title} · Primer`}</title>
      <div className="goal-head">
        <p className="cite">
          <span>{goal.level}</span>
          <span>{goal.minutesPerDay} min/day</span>
          <span>{goal.formats.join(", ") || "all formats"}</span>
        </p>
        <h1 data-testid="goal-title">{goal.title}</h1>
        <p className="cite">
          <span>{counts.items} items</span>
          <span>{counts.quizzes} quizzes</span>
          <span>{counts.viewed} viewed</span>
        </p>
      </div>

      <div className="research-bar">
        {/* One focal action: the feed once there is something to read, research before that. */}
        <Link className={counts.items ? "btn primary" : "btn"} href={`/goals/${id}/feed`} data-testid="open-feed">Open feed</Link>
        <button className={counts.items ? undefined : "primary"} data-testid="research-btn" onClick={research} disabled={busy || requesting}>
          {busy ? "Researching…" : requesting ? "Requesting…" : counts.items ? "Research again" : "Run research"}
        </button>
        {counts.items > 0 && (
          <Link className="btn" href={`/goals/${id}/feed?fresh=1`} data-testid="fresh-feed">New this month</Link>
        )}
      </div>
      <p className="lede">
        Research is the only step that calls a language model. It checks your existing library first and
        skips the model when that already covers the goal.
      </p>
      {msg && <p className="error" role="alert" data-testid="research-msg" style={{ marginTop: "0.75rem" }}>{msg}</p>}

      <section className="section panel" aria-labelledby="run-h">
        <div className="section-head">
          <h2 id="run-h">Last research run</h2>
          {run && <span className="run-status" data-state={run.status} data-testid="run-status">{run.status}</span>}
        </div>
        {!run ? (
          <p className="muted">Not researched yet. Run research to build this goal&apos;s library.</p>
        ) : (
          <>
            {(busy || run.progress) && <ResearchProgress run={run} />}
            {run.error && <p className="error">{run.error}</p>}
            <dl className="readout">
              <dt>mode</dt><dd>{run.mode ?? "pending"}</dd>
              <dt>added</dt><dd>{fmt(run.items_added)} new items</dd>
              <dt>linked</dt><dd>{fmt(run.items_linked)} from your library</dd>
              <dt>llm calls</dt><dd>{fmt(run.llm_calls)}</dd>
              <dt>tokens</dt><dd>{fmt(run.input_tokens)} in, {fmt(run.output_tokens)} out</dd>
              {trace?.rounds !== undefined && <><dt>rounds</dt><dd>{trace.rounds}</dd></>}
              {trace?.llmCalls !== undefined && trace.llmCalls !== run.llm_calls && <><dt>trace calls</dt><dd>{trace.llmCalls}</dd></>}
              {trace && trace.fetched.length > 0 && (
                <><dt>fetched</dt><dd>{trace.fetched.map((f) => `${f.source} ${f.n}`).join(", ")}</dd></>
              )}
              {trace?.enriched !== undefined && (
                <><dt>summaries</dt><dd>{trace.enriched} by model{trace.fallback ? `, ${trace.fallback} extractive` : ""}</dd></>
              )}
              {trace?.budgetExhausted !== undefined && (
                <><dt>budget</dt><dd className={trace.budgetExhausted ? "error" : undefined}>{trace.budgetExhausted ? "exhausted, results may be partial" : "within limit"}</dd></>
              )}
            </dl>
            {trace && trace.coverage.length > 0 && (
              <>
                <h3 style={{ marginTop: "1.25rem" }}>Coverage by topic</h3>
                <ul className="coverage" data-testid="trace-coverage">
                  {trace.coverage.map((c) => (
                    <li key={c.topic}>
                      <span>{c.topic}</span>
                      <span className="folio">{c.before !== undefined && c.before !== c.n ? `${c.before} to ${c.n}` : c.n}</span>
                      <span className="bar" aria-hidden="true"><i style={{ width: `${(c.n / maxCov) * 100}%` }} /></span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </section>

      <section className="section" aria-labelledby="topics-h">
        <div className="section-head">
          <h2 id="topics-h">{stats.length ? "Skill map" : "Syllabus"}</h2>
          {stats.length > 0 && <span className="folio">{Math.round(overall * 100)}% overall</span>}
        </div>
        {stats.length ? (
          <ol className="skillmap" data-testid="topic-list">
            {stats.map((t, i) => (
              <li key={t.name} style={{ "--m": t.mastery, "--i": i } as React.CSSProperties}>
                <Link href={`/goals/${id}/feed?topic=${encodeURIComponent(t.name)}`} data-testid="skill-topic"
                  aria-label={`${t.name}: ${Math.round(t.mastery * 100)}% mastered, ${t.items} items, ${t.viewed} viewed. Open these cards.`}>
                  <span className="folio">{String(i + 1).padStart(2, "0")}</span>
                  <span className="skill-name">{t.name}</span>
                  <span className="skill-pct">{Math.round(t.mastery * 100)}%</span>
                  <span className="skill-bar" aria-hidden="true"><i /></span>
                  <span className="cite skill-meta"><span>{t.items} items</span><span>{t.viewed} viewed</span></span>
                </Link>
              </li>
            ))}
          </ol>
        ) : topics.length ? (
          <ol className="topics" data-testid="topic-list">
            {topics.map((t, i) => (
              <li key={t.name}><span className="folio">{String(i + 1).padStart(2, "0")}</span><span>{t.name}</span></li>
            ))}
          </ol>
        ) : (
          <p className="status">Topics appear after the first research run.</p>
        )}
      </section>

      <section className="section" aria-labelledby="search-h">
        <div className="section-head"><h2 id="search-h">Search this goal</h2></div>
        <form className="search-form" onSubmit={runSearch} role="search">
          <label className="sr-only" htmlFor="goal-search">Search this goal&apos;s library</label>
          <input id="goal-search" type="search" data-testid="search-input" value={query}
            onChange={(e) => setQuery(e.target.value)} placeholder="A word or idea from this goal" />
          <button type="submit" data-testid="search-btn" disabled={search.state === "loading"}>Search</button>
        </form>
        <div aria-live="polite">
          {search.state === "loading" && <p className="status">Searching…</p>}
          {search.state === "error" && <p className="error status" role="alert">Search failed. Try again.</p>}
          {search.state === "done" && (search.items.length ? (
            <ul className="results" data-testid="search-results">
              {search.items.map((it) => (
                <li key={it.id}>
                  <p className="cite" style={{ marginTop: 0 }}><span>{it.type}</span>{it.topic && <span>{it.topic}</span>}</p>
                  <a href={it.url} target="_blank" rel="noopener noreferrer">{it.title}</a>
                  {it.summary && it.summary !== it.title && <p>{it.summary}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="status" data-testid="search-results">No matches in this goal&apos;s library.</p>
          ))}
        </div>
      </section>
    </>
  );
}
