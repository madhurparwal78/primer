"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { FeedCandidate } from "@/lib/types";

interface Run {
  id: string; status: string; mode: string | null; items_added: number; items_linked: number;
  llm_calls: number; input_tokens: number; output_tokens: number; error: string | null;
  trace?: unknown;
}
interface GoalData {
  goal: { id: string; title: string; level: string; minutesPerDay: number; formats: string[]; topics: { name: string; order: number }[] };
  runs: Run[];
  counts: { items: number; quizzes: number; viewed: number };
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
      </div>
      <p className="lede">
        Research is the only step that calls a language model. It checks your existing library first and
        skips the model when that already covers the goal.
      </p>
      {msg && <p className="error" role="alert" data-testid="research-msg" style={{ marginTop: "0.75rem" }}>{msg}</p>}

      <section className="section panel" aria-labelledby="run-h" aria-live="polite">
        <div className="section-head">
          <h2 id="run-h">Last research run</h2>
          {run && <span className="run-status" data-state={run.status} data-testid="run-status">{run.status}</span>}
        </div>
        {!run ? (
          <p className="muted">Not researched yet. Run research to build this goal&apos;s library.</p>
        ) : (
          <>
            {busy && <p>{run.status === "queued" ? "Waiting for the worker to pick this up." : "Fetching sources and summarizing. This page updates every 2 seconds."}</p>}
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
        <div className="section-head"><h2 id="topics-h">Syllabus</h2></div>
        {topics.length ? (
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
            onChange={(e) => setQuery(e.target.value)} placeholder="e.g. reranking, chunk size" />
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
