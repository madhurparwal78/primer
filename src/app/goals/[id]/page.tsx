"use client";

import { QaThrow, ErrorView } from "@/components/error-view";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, BookOpen, Check, ClipboardCheck, ChevronRight, Loader2, Play, RefreshCw, Search, Sparkles, X } from "lucide-react";
import type { FeedCandidate } from "@/lib/types";
import { ProgressRing } from "@/components/progress-ring";
import { clean } from "@/components/text";
import { friendlyError, plural } from "@/components/format";
import { GoalMenu } from "@/components/goal-menu";
import { CATEGORIES, goalKind, readQuestions } from "@/components/careers";
import { useReducedMotion } from "@/components/use-reduced-motion";
import { useCountUp, useSteppedStage } from "@/components/use-stepped-progress";
import type { InterviewQuestion } from "@/lib/types";
import { readAttempt, type Attempt } from "@/components/tests";
import { when } from "@/components/dashboard";
import { mockHref } from "@/components/mock-interview";
import { BlueprintCard } from "@/components/blueprint";
import { RoadmapCard } from "@/components/roadmap";
import { PageGuide } from "@/components/page-guide";

interface Progress {
  stage: string; message?: string; done?: number; total?: number;
  fetched?: Record<string, number>; llmCalls?: number; llmBudget?: number; round?: number; updatedAt?: string;
  queuePosition?: number; queuedBehind?: string; etaSeconds?: number; sourcesHuman?: unknown;
}
interface Run {
  id: string; status: string; mode: string | null; items_added: number; items_linked: number;
  llm_calls: number; input_tokens: number; output_tokens: number; error: string | null;
  trace?: unknown; progress?: Progress | null;
  created_at?: string; started_at?: string | null; finished_at?: string | null;
}
interface GoalData {
  goal: { id: string; kind?: unknown; isJob?: unknown; title: string; level: string; minutesPerDay: number; formats: string[]; topics: { name: string; order?: number }[] };
  kind?: unknown;
  isJob?: unknown;
  runs: Run[];
  counts: { items: number; quizzes: number; viewed: number };
  topicStats?: unknown;
  ready?: unknown;
  deepdives?: { ready?: unknown; pending?: unknown };
}
interface TopicStat { name: string; order: number; items: number; viewed: number; mastery: number }

const active = (s?: string) => s === "queued" || s === "running";
const n0 = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const fmt = (n: number) => n.toLocaleString("en-US");
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function readTopicStats(v: unknown): TopicStat[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string")
    .map((t) => ({ name: t.name as string, order: n0(t.order), items: n0(t.items), viewed: n0(t.viewed), mastery: Math.min(1, Math.max(0, n0(t.mastery))) }))
    .sort((a, b) => a.order - b.order);
}

const STAGES: { id: string; title: string; note: string }[] = [
  { id: "planning", title: "Mapping the topic", note: "Breaking it into a short syllabus" },
  { id: "library", title: "Checking your library", note: "Reusing what Primer already has" },
  { id: "fetching", title: "Finding sources", note: "Articles, videos, papers and guides" },
  { id: "reading", title: "Reading", note: "Pulling the useful parts out of each page" },
  { id: "summarizing", title: "Writing your cards", note: "Key ideas, diagrams and quiz questions" },
  { id: "reflecting", title: "Filling gaps", note: "Looking again where coverage is thin" },
  { id: "saving", title: "Saving", note: "Putting it all in order" },
  { id: "done", title: "Ready", note: "Your first session is waiting" },
];
const SOURCE: Record<string, [string, string]> = {
  arxiv: ["paper", "papers"], "arxiv:fresh": ["new paper", "new papers"], hn: ["discussion", "discussions"],
  "hn:fresh": ["new discussion", "new discussions"], searxng: ["web page", "web pages"], youtube: ["video", "videos"],
  "youtube:explainer": ["explainer video", "explainer videos"], curated: ["curated link", "curated links"],
  wikipedia: ["Wikipedia article", "Wikipedia articles"],
};
const WAIT: Record<string, string> = {
  queued: "Your research starts as soon as the one ahead of it finishes.",
  planning: "Mapping the subject into a short syllabus. Topics appear here in a moment.",
  library: "Checking which cards Primer already has for this subject.",
  fetching: "Searching articles, videos and guides for each topic.",
  reading: "Reading the best pages and keeping only what is useful.",
  summarizing: "Turning what was read into short cards, diagrams and quiz questions.",
  reflecting: "Looking again where a topic is still thin.",
  saving: "Almost there: putting your first session in order.",
};
const STATUS: Record<string, string> = { queued: "Queued", running: "In progress", succeeded: "Done", failed: "Stopped" };
// Backend may send a ready-made human summary (string, list or {label: count}); otherwise derive one from fetched counts.
function sourcesText(human: unknown, fetched: [string, number][]): string[] {
  if (typeof human === "string" && human.trim()) return [human.trim()];
  if (Array.isArray(human)) return human.filter((x): x is string => typeof x === "string" && !!x.trim());
  if (human && typeof human === "object") return Object.entries(human).filter(([, v]) => typeof v === "number" && v > 0).map(([k, v]) => `${v} ${k}`);
  return fetched.map(([k, v]) => { const [one, many] = SOURCE[k] ?? SOURCE[k.split(":")[0]] ?? ["source", "sources"]; return plural(v, one, many); });
}

// The 1s ticker lives here so only this text re-renders each second, not the whole timeline.
function Elapsed({ start, end, live }: { start?: string | null; end?: string | null; live: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const s = Date.parse(start ?? "");
  const e = end ? Date.parse(end) : live ? now : NaN;
  return Number.isFinite(s) && Number.isFinite(e) ? <span className="meta">{clock(e - s)}</span> : null;
}

// Counts up the leading number of a label like "12 web pages".
function Counted({ text, reduced }: { text: string; reduced: boolean }) {
  const m = /^(\d[\d,]*)(.*)$/s.exec(text);
  const n = useCountUp(m ? Number(m[1].replace(/,/g, "")) : 0, reduced);
  return <>{m ? `${fmt(n)}${m[2]}` : text}</>;
}

// The new line fades in over the old one; the old one is removed once its fade ends.
function Crossfade({ text, reduced, testId }: { text: string; reduced: boolean; testId?: string }) {
  const [prev, setPrev] = useState<{ cur: string; old: string }>({ cur: text, old: "" });
  if (prev.cur !== text) setPrev({ cur: text, old: reduced ? "" : prev.cur });
  return (
    <span className="xfade">
      {prev.old && <span key={`o-${prev.old}`} className="xfade-out" aria-hidden="true" onAnimationEnd={() => setPrev((s) => ({ ...s, old: "" }))}>{prev.old}</span>}
      <span key={prev.cur} className="xfade-in" data-testid={testId}>{text}</span>
    </span>
  );
}

// The research panel shows a displayed stage that walks toward the real one a step at a time (see useSteppedStage), so
// stages finished between polls still play in order. data-stage keeps the real stage; data-shown is what is on screen.
function ResearchPanel({ run, topics, items }: { run: Run; topics: string[]; items: number }) {
  const p = run.progress;
  const busy = active(run.status);
  const reduced = useReducedMotion();
  const stage = p?.stage ?? (run.status === "queued" ? "queued" : run.status === "failed" ? "failed" : busy ? "planning" : "done");
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => { setSeen((s) => (s.includes(stage) ? s : [...s, stage])); }, [stage]);

  const steps = STAGES.filter((s) => s.id !== "reflecting" || n0(p?.round) > 1 || seen.includes("reflecting"));
  const skipped = (i: number) => run.mode === "library" && stage === "done" && i > 1 && i < steps.length - 1;
  // On failure the walk stops at the last stage that actually ran, which then turns into the failed step.
  const failing = stage === "failed" ? steps[Math.max(0, ...seen.map((k) => steps.findIndex((s) => s.id === k)))].id : "";
  const order = ["queued", ...steps.filter((_, i) => !skipped(i)).map((s) => s.id)];
  const shown = useSteppedStage(order, failing || stage, reduced);
  const show = failing && shown === failing ? "failed" : shown;
  const settled = show === stage;
  const working = busy || !settled;

  const cur = steps.findIndex((s) => s.id === show);
  const failedAt = steps.findIndex((s) => s.id === failing);
  const determinate = settled && typeof p?.done === "number" && typeof p?.total === "number" && p.total > 0;
  const done = useCountUp(determinate ? n0(p?.done) : 0, reduced);
  // The bar is overall progress through the steps (plus the current step's done/total), so it only ever moves forward.
  const want = show === "done" ? 100 : cur < 0 ? 0 : Math.min(100, ((cur + (determinate ? Math.min(1, n0(p?.done) / n0(p?.total)) : 0)) / (steps.length - 1)) * 100);
  const [bar, setBar] = useState({ id: run.id, v: want });
  if (bar.id !== run.id || want > bar.v) setBar({ id: run.id, v: want });
  const pct = Math.round(bar.id === run.id ? Math.max(bar.v, want) : want);

  const fetched = Object.entries(p?.fetched ?? {}).filter(([, v]) => typeof v === "number" && v > 0);
  const sources = sourcesText(p?.sourcesHuman, fetched);
  const cards = n0((p as { items?: unknown } | null | undefined)?.items);
  const eta = n0(p?.etaSeconds) > 0 ? `about ${Math.max(1, Math.round(n0(p?.etaSeconds) / 60))} min` : "";
  const queued = show === "queued"
    ? [p?.queuedBehind ? `Queued behind “${clean(p.queuedBehind)}”` : n0(p?.queuePosition) > 0 ? `Number ${n0(p?.queuePosition)} in line` : "", eta].filter(Boolean).join(" · ")
    : "";
  const label = show === "queued" ? "Waiting to start" : show === "failed" ? "Research stopped" : STAGES.find((s) => s.id === show)?.title ?? show;
  const status = settled ? run.status : "running";

  return (
    <section className="panel coach-research" aria-labelledby="research-h">
      <div className="panel-head">
        <h2 id="research-h">{working ? "Preparing your cards" : run.status === "failed" ? "Research stopped" : "Research finished"}</h2>
        <span className="pill" data-state={status} data-testid="run-status">{STATUS[status] ?? "In progress"}</span>
      </div>
      <div className="timeline" data-testid="research-progress" data-stage={stage} data-shown={show}>
        <p className="sr-only" aria-live="polite">Research: {label}</p>
        <div className="timeline-head">
          <span className="timeline-title">{working && show !== "failed" ? <Loader2 size={18} className="spin" aria-hidden="true" /> : show === "failed" ? <X size={18} aria-hidden="true" /> : <Check size={18} aria-hidden="true" />} {label}</span>
          <Elapsed start={run.started_at ?? run.created_at} end={run.finished_at} live={busy} />
        </div>
        {working && show !== "failed" && (
          <div className={show === "queued" ? "bar indeterminate" : "bar"} role="progressbar" aria-label="Research progress"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={show === "queued" ? undefined : pct}
            aria-valuetext={show === "queued" ? "Waiting" : determinate ? `${label}: ${p?.done} of ${p?.total}` : label}>
            <i style={show === "queued" ? undefined : { width: `${pct}%` }} />
          </div>
        )}
        <ol className="tl">
          {steps.map((s, i) => {
            const state = show === "failed"
              ? (i < failedAt ? "complete" : i === failedAt ? "failed" : "pending")
              : skipped(i) ? "skipped"
              : i < cur || (show === "done" && i === cur) ? "complete"
              : i === cur ? "current" : "pending";
            return (
              <li key={`${s.id}-${state}`} data-state={state} aria-current={state === "current" ? "step" : undefined}>
                <span className="tl-dot" aria-hidden="true">{state === "complete" ? <Check size={12} strokeWidth={3} /> : state === "failed" ? <X size={12} strokeWidth={3} /> : null}</span>
                <span className="tl-text">
                  <strong>{s.title}</strong>
                  {(state === "current" || state === "failed") && <small>{s.note}{determinate && state === "current" ? ` · ${fmt(done)} of ${fmt(n0(p?.total))}` : ""}</small>}
                </span>
                <span className="sr-only">{state === "complete" ? "done" : state === "current" ? "in progress" : state}</span>
              </li>
            );
          })}
        </ol>
        {queued && <p className="queue-line" data-testid="queue-line">{queued}</p>}
        {(cards > 0 || sources.length > 0) && (
          <p className="meta tl-counts">
            {cards > 0 && <span><Counted text={plural(cards, "card")} reduced={reduced} /></span>}
            {sources.map((x) => <span key={x.replace(/^[\d,]+\s*/, "")}><Counted text={x} reduced={reduced} /></span>)}
          </p>
        )}
      </div>
      {run.status === "failed" && settled && <p className="error">Research stopped before it finished. Try Research more in a few minutes.</p>}
      {working && show !== "failed" && (
        <div className="wait">
          <h3>While you wait</h3>
          <p><Crossfade text={WAIT[show] ?? WAIT.saving} reduced={reduced} testId="wait-copy" /></p>
          {topics.length > 0 && <p>Your syllabus so far: {topics.slice(0, 6).map((t) => clean(t)).join(" · ")}.</p>}
          <p className="muted">{items > 0 ? "Cards are already arriving: you can start now and new ones join your next session." : "You can leave this page; research keeps going."}</p>
        </div>
      )}
    </section>
  );
}

// Interview (and job) goals: how many practice questions exist per category, refreshed while research runs.
function InterviewPanel({ goalId, interview, busy }: { goalId: string; interview: boolean; busy: boolean }) {
  const [qs, setQs] = useState<InterviewQuestion[] | null>(null);
  useEffect(() => {
    const load = () => fetch(`/api/goals/${goalId}/questions`).then((r) => (r.ok ? r.json() : null))
      .then((d: { questions?: unknown } | null) => setQs(d ? readQuestions(d.questions) : [])).catch(() => setQs([]));
    load();
    if (!busy) return;
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [goalId, busy]);
  if (!interview && !qs?.length) return null;
  const count = (c: string) => qs?.filter((q) => q.category === c).length ?? 0;
  return (
    <section className="panel interview-panel" aria-labelledby="iq-h" data-testid="interview-panel">
      <div className="panel-head">
        <h2 id="iq-h">Interview questions</h2>
        <span className="meta">{qs === null ? "Loading" : plural(qs.length, "question")}</span>
      </div>
      {qs && qs.length > 0 ? (
        <>
          <dl className="iq-counts">
            {CATEGORIES.map((c) => <div key={c.value} data-empty={count(c.value) === 0 || undefined}><dt>{c.label}</dt><dd>{count(c.value)}</dd></div>)}
          </dl>
          <div className="row">
            <Link className="btn primary lg" href={`/goals/${goalId}/questions`} data-testid="practice-questions">Practice questions <ChevronRight size={18} aria-hidden="true" /></Link>
            <Link className="btn lg" href={mockHref({ goalId })} data-testid="goal-mock">Mock interview</Link>
          </div>
        </>
      ) : qs ? (
        <p className="muted">{busy ? "Questions are written while research runs. They appear here as soon as they are ready." : "No questions yet. Run research to write them."}</p>
      ) : null}
    </section>
  );
}

// Past tests for this goal, newest first; hidden until there is at least one.
function TestHistory({ goalId }: { goalId: string }) {
  const [tests, setTests] = useState<Attempt[]>([]);
  useEffect(() => {
    fetch(`/api/tests?goalId=${goalId}`).then((r) => (r.ok ? r.json() : null))
      .then((d: { attempts?: unknown } | null) => {
        const raw = d?.attempts;
        setTests((Array.isArray(raw) ? raw : []).map(readAttempt).filter((a): a is Attempt => !!a));
      }).catch(() => {});
  }, [goalId]);
  if (!tests.length) return null;
  return (
    <section className="test-history" aria-labelledby="tests-h" data-testid="test-history">
      <h2 id="tests-h" className="section-title">Tests</h2>
      <ul className="goal-list">
        {tests.slice(0, 10).map((t) => (
          <li key={t.id} className="goal-li">
            <Link href={`/goals/${goalId}/test?attempt=${t.id}`} className="goal-row">
              <span className="goal-row-title">{t.submittedAt ? when(t.submittedAt, true) : "In progress"}</span>
              <span className="meta">{plural(t.questionCount, "question")}{t.overtime ? " · overtime" : ""}</span>
              <span className="dash-score">{t.submittedAt && t.score !== null ? `${t.score}%` : "Resume"}</span>
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function GoalPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<GoalData | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ok" | "missing" | "error" | "forbidden">("loading");
  const [run, setRun] = useState<Run | null>(null);
  const [msg, setMsg] = useState("");
  const [notice, setNotice] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ state: "idle" | "loading" | "error" } | { state: "done"; items: FeedCandidate[] }>({ state: "idle" });

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/goals/${id}`);
      if (r.status === 404) { setLoadState("missing"); return; }
      if (r.status === 403) { setLoadState("forbidden"); return; }
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as GoalData;
      setData(d);
      // Keep the polled copy of a still-running run (it carries fresher progress); otherwise take the latest row.
      const latest = d.runs[0] ?? null;
      setRun((cur) => (cur && latest && cur.id === latest.id && active(cur.status) && active(latest.status) ? cur : latest));
      setLoadState("ok");
    } catch {
      setLoadState((s) => (s === "ok" ? s : "error"));
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // While research runs: poll the run every 2s; whenever its progress changes (stage, counts, timestamp), refetch the goal
  // so the syllabus, card count, skill map and "Start learning now" appear without a reload.
  const lastSig = useRef("");
  useEffect(() => {
    if (!run || !active(run.status)) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/runs/${run.id}`).catch(() => null);
      if (!r?.ok) return;
      const next = (await r.json()) as Run;
      setRun(next);
      const p = next.progress;
      const sig = [next.status, p?.stage, p?.done, p?.total, p?.updatedAt, next.items_added].join("|");
      if (sig !== lastSig.current) { lastSig.current = sig; load(); }
    }, 2000);
    return () => clearInterval(t);
  }, [run, load]);

  async function research() {
    setMsg("");
    setRequesting(true);
    try {
      const r = await fetch(`/api/goals/${id}/research`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const d = (await r.json()) as { runId?: string; error?: string };
      if (r.status === 202 && d.runId) {
        setRun({ id: d.runId, status: "queued", mode: null, items_added: 0, items_linked: 0, llm_calls: 0, input_tokens: 0, output_tokens: 0, error: null });
      } else if (r.status === 409) setMsg("Research is already running for this goal.");
      else if (r.status === 429) setMsg(friendlyError(d.error, "Research is rate limited. Try again a little later."));
      else setMsg(friendlyError(d.error, "Research could not be started."));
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

  if (loadState === "loading") {
    return <div className="goal-page" aria-busy="true"><div className="skeleton hero-skel" /><div className="skeleton list-skel" /></div>;
  }
  if (loadState === "forbidden") {
    return <ErrorView kind="forbidden" title="This belongs to another account" body="Goals are private to the account that made them. Sign in with that account, or open one of yours." homeLabel="My goals" />;
  }
  if (loadState === "missing" || loadState === "error" || !data) {
    return (
      <div className="error-box" role="alert">
        <title>{loadState === "missing" ? "Goal not found · Primer" : "Something went wrong · Primer"}</title>
        <h1>{loadState === "missing" ? "Goal not found" : "Could not load this goal"}</h1>
        <p>{loadState === "missing" ? "It may have been deleted, or the link is wrong." : "The server or database did not answer."}</p>
        <div className="row">
          {loadState === "error" && <button className="btn" onClick={() => { setLoadState("loading"); load(); }}>Retry</button>}
          <Link className="btn" href="/">Home</Link>
        </div>
      </div>
    );
  }

  const { goal, counts } = data;
  const stats = readTopicStats(data.topicStats);
  const topics = stats.length ? stats.map((s) => s.name) : [...(goal.topics ?? [])].sort((a, b) => n0(a.order) - n0(b.order)).map((t) => t.name);
  const mastery = stats.length ? stats.reduce((s, t) => s + t.mastery, 0) / stats.length : 0;
  const busy = active(run?.status);
  const ready = data.ready === true || counts.items > 0;
  const articlesReady = n0(data.deepdives?.ready);
  const articlesPending = n0(data.deepdives?.pending);
  const startLabel = busy ? (counts.items > 0 ? "Start learning now" : "Preparing your first cards…") : "Start learning";

  return (
    <div className="goal-page">
      <QaThrow />
      <title>{`${clean(goal.title)} · Primer`}</title>
      <div className="goal-top">
        <Link href="/" className="back-link"><ArrowLeft size={16} aria-hidden="true" /> All goals</Link>
        <button className="icon-btn" data-testid="search-toggle" aria-expanded={searchOpen} aria-controls="goal-search-panel" aria-label="Search this goal"
          onClick={() => setSearchOpen((o) => !o)}>
          <Search size={20} aria-hidden="true" />
        </button>
        <GoalMenu goalId={id} title={clean(goal.title)} onDone={(action, message) => {
          if (action === "delete") { router.push(`/?notice=${encodeURIComponent(message)}`); return; }
          setMsg(""); setNotice(message); load();
        }} />
      </div>
      {notice && <p className="notice" role="status" data-testid="goal-notice">{notice}</p>}

      <section className="coach-hero" aria-labelledby="goal-h">
        <ProgressRing value={mastery} label="Average mastery" />
        <div className="coach-hero-text">
          <h1 id="goal-h" data-testid="goal-title">{clean(goal.title)}</h1>
          <p className="meta">
            {counts.items > 0 ? `${plural(counts.items, "card")} · ${fmt(counts.viewed)} seen · ${goal.minutesPerDay} min a day` : `${goal.level} · ${goal.minutesPerDay} min a day`}
          </p>
          {(articlesReady > 0 || articlesPending > 0) && (
            <p className="articles-ready" data-testid="articles-ready">
              <BookOpen size={16} aria-hidden="true" />
              {articlesReady > 0 ? `${plural(articlesReady, "article")} ready to read` : ""}
              {articlesPending > 0 ? `${articlesReady > 0 ? " · " : ""}${articlesPending} being written` : ""}
            </p>
          )}
        </div>
      </section>
      <PageGuide page="goal" />

      <div className="coach-cta">
        {ready ? (
          <Link className="btn primary xl" href={`/goals/${id}/feed`} data-testid="open-feed"><Play size={18} aria-hidden="true" /> {startLabel}</Link>
        ) : (
          <button className="btn primary xl" disabled data-testid="open-feed"><Loader2 size={18} className="spin" aria-hidden="true" /> {startLabel}</button>
        )}
        <div className="coach-secondary">
          {counts.items > 0 && <Link className="btn ghost" href={`/goals/${id}/feed?fresh=1`} data-testid="fresh-feed"><Sparkles size={16} aria-hidden="true" /> New this month</Link>}
          {counts.items > 0 && <Link className="btn ghost" href={`/goals/${id}/test`} data-testid="take-test"><ClipboardCheck size={16} aria-hidden="true" /> Take a test</Link>}
          <button className="btn ghost" data-testid="research-btn" onClick={research} disabled={busy || requesting}>
            <RefreshCw size={16} aria-hidden="true" className={busy ? "spin" : undefined} /> {busy ? "Researching" : requesting ? "Starting" : counts.items ? "Research more" : "Run research"}
          </button>
        </div>
      </div>
      {msg && <p className="error" role="alert" data-testid="research-msg">{msg}</p>}

      {searchOpen && (
        <section id="goal-search-panel" className="search-panel" aria-label="Search this goal">
          <form className="search-form" onSubmit={runSearch} role="search">
            <Search size={18} aria-hidden="true" />
            <label className="sr-only" htmlFor="goal-search">Search this goal</label>
            <input id="goal-search" type="search" data-testid="search-input" value={query} autoFocus
              onChange={(e) => setQuery(e.target.value)} placeholder="Search your cards" />
            <button type="submit" className="btn" data-testid="search-btn" disabled={search.state === "loading"}>Search</button>
          </form>
          <div aria-live="polite">
            {search.state === "loading" && <p className="muted">Searching…</p>}
            {search.state === "error" && <p className="error" role="alert">Search failed. Try again.</p>}
            {search.state === "done" && (search.items.length ? (
              <ul className="results" data-testid="search-results">
                {search.items.map((it) => (
                  <li key={it.id}>
                    <Link href={`/learn/${it.id}?goal=${id}`}>{clean(it.title)}</Link>
                    {it.about && <p>{clean(it.about)}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="muted" data-testid="search-results">No matches yet.</p>)}
          </div>
        </section>
      )}

      {run && (busy || run.status === "failed" || (run.progress && Date.now() - Date.parse(run.finished_at ?? "") < 10 * 60_000)) ? (
        <ResearchPanel run={run} topics={topics} items={counts.items} />
      ) : run ? (
        <details className="run-details">
          <summary>
            Last research <span className="pill" data-state={run.status} data-testid="run-status">{STATUS[run.status] ?? run.status}</span>
          </summary>
          <dl className="readout">
            <dt>New cards</dt><dd>{fmt(run.items_added)}</dd>
            <dt>From your library</dt><dd>{fmt(run.items_linked)}</dd>
          </dl>
        </details>
      ) : null}

      {(() => {
        const k = goalKind({ kind: goal.kind ?? data.kind, isJob: goal.isJob ?? data.isJob });
        return k !== "learn" ? <><InterviewPanel goalId={id} interview={k === "interview"} busy={busy} /><BlueprintCard goalId={id} topics={topics} /><RoadmapCard goalId={id} /></> : null;
      })()}

      <TestHistory goalId={id} />

      <section className="skills" aria-labelledby="skills-h">
        <h2 id="skills-h" className="section-title">{stats.length ? "Skill map" : "Syllabus"}</h2>
        {stats.length ? (
          <ol className="skillmap" data-testid="topic-list">
            {stats.map((t, i) => (
              <li key={t.name} style={{ "--m": t.mastery, "--i": i } as React.CSSProperties}>
                <Link href={`/goals/${id}/feed?topic=${encodeURIComponent(t.name)}`} data-testid="skill-topic"
                  aria-label={`${t.name}: ${Math.round(t.mastery * 100)}% mastered, ${t.items} items, ${t.viewed} viewed. Open these cards.`}>
                  <span className="skill-index">{i + 1}</span>
                  <span className="skill-main">
                    <span className="skill-name">{clean(t.name)}</span>
                    <span className="skill-bar" aria-hidden="true"><i /></span>
                    <span className="meta">{t.viewed} of {t.items} seen</span>
                  </span>
                  <span className="skill-pct">{Math.round(t.mastery * 100)}%</span>
                  <ChevronRight size={18} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ol>
        ) : topics.length ? (
          <ol className="skillmap plain" data-testid="topic-list">
            {topics.map((t, i) => <li key={t}><span className="skill-index">{i + 1}</span><span className="skill-name">{t}</span></li>)}
          </ol>
        ) : (
          <p className="muted">Topics appear after research maps the subject.</p>
        )}
      </section>
    </div>
  );
}
