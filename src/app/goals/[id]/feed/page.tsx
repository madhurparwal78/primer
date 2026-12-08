"use client";

import { QaThrow } from "@/components/error-view";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Bookmark, BookOpen, Check, Code, ExternalLink, Flag, Heart, MoreHorizontal, PartyPopper, RotateCcw, X } from "lucide-react";
import type { Animation, CardRole, FeedCandidate, FeedCard } from "@/lib/types";
import { FlowChart, FlowDialogButton } from "@/components/flow-diagram";
import { sourceLabel } from "@/components/source-label";
import { clean, cleanAll } from "@/components/text";
import { goalKind, readQuestion } from "@/components/careers";
import { QuestionCard } from "@/components/question-card";
import { matchSim, type SimId } from "@/components/sims/logic";
import { Sim } from "@/components/sims/sims";

type Kind = "view" | "like" | "unlike" | "save" | "unsave" | "skip" | "report" | "got_it" | "not_yet";
type Post = (itemId: string, kind: Kind, dwellMs?: number) => void;
// Backend fields that may not be present on older rows or before the backend change lands.
type Item = FeedCandidate & { role?: CardRole | null; keyPoints?: unknown; flow?: unknown; liked?: unknown; saved?: unknown };
type Reason = "empty" | "all_seen" | "none_fresh";
type Card = FeedCard | { kind: "animation"; animation: Animation } | { kind: "question"; question: unknown } | { kind: "sim"; sim: SimId };
// Windowed cards unmount off-screen; answers and lesson progress live here so a card scrolled back to keeps them
// (and a quiz is never answered twice).
type Memory = Map<string, unknown>;

// KaTeX + the scene engine only load when an explainer card is actually rendered.
const SceneRenderer = dynamic(() => import("@/components/scene-renderer").then((m) => m.SceneRenderer), { ssr: false });
// Only the current card ±WINDOW is mounted; media (iframes, video) only within ±1.
const WINDOW = 2;

const strings = (v: unknown, max: number) =>
  Array.isArray(v) ? cleanAll(v.filter((p): p is string => typeof p === "string")).slice(0, max) : [];
// A "Predict, then run" sim goes right after the first card whose topic, title or about matches it, once per session.
const SIM_SEEN = "primer:sims-shown";
const simsSeen = (): string[] => { try { return JSON.parse(sessionStorage.getItem(SIM_SEEN) ?? "[]"); } catch { return []; } };
function withSims(cards: Card[]): Card[] {
  const skip = new Set(simsSeen());
  const out: Card[] = [];
  for (const c of cards) {
    out.push(c);
    if (c.kind !== "item") continue;
    const it = c.item as Item;
    const sim = matchSim(it.topic, it.title, it.about);
    if (sim && !skip.has(sim)) { skip.add(sim); out.push({ kind: "sim", sim }); }
  }
  return out;
}
const firstSentence = (s: string) => (s.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? s).trim();

export default function FeedPage() {
  const { id: goalId } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const topic = sp.get("topic");
  const fresh = sp.get("fresh") === "1";
  const review = sp.get("review") === "1";
  const query = new URLSearchParams({ ...(topic ? { topic } : {}), ...(fresh ? { fresh: "1" } : {}), ...(review ? { review: "1" } : {}) }).toString();
  const [reason, setReason] = useState<Reason | null>(null);
  const [goalTitle, setGoalTitle] = useState("");
  const [hiring, setHiring] = useState(false);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(0);
  const [viewed, setViewed] = useState(0);
  const [quizzed, setQuizzed] = useState(0);
  const [deepReady, setDeepReady] = useState<Set<string>>(() => new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const ioRef = useRef<IntersectionObserver | null>(null);
  const memory = useRef<Memory>(new Map()).current;
  const onAnswered = useCallback(() => setQuizzed((n) => n + 1), []);

  const send: Post = useCallback((itemId, kind, dwellMs) => {
    fetch("/api/interactions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ goalId, itemId, kind, dwellMs }), keepalive: true,
    }).catch(() => {});
  }, [goalId]);
  // A card counts as viewed after 3s on screen or on the first interaction with it, never on a scroll-past.
  const viewedIds = useRef(new Set<string>());
  const markViewed = useCallback((itemId: string) => {
    if (viewedIds.current.has(itemId)) return;
    viewedIds.current.add(itemId);
    setViewed(viewedIds.current.size);
    send(itemId, "view");
  }, [send]);
  const post: Post = useCallback((itemId, kind, dwellMs) => {
    if (kind === "view") { markViewed(itemId); return; }
    if (kind !== "skip") markViewed(itemId);
    send(itemId, kind, dwellMs);
  }, [markViewed, send]);
  useEffect(() => {
    fetch(`/api/goals/${goalId}`).then((r) => (r.ok ? r.json() : null))
      .then((d: { goal?: { title?: string; kind?: unknown; isJob?: unknown }; kind?: unknown; isJob?: unknown } | null) => {
        setGoalTitle(clean(d?.goal?.title));
        setHiring(goalKind({ kind: d?.goal?.kind ?? d?.kind, isJob: d?.goal?.isJob ?? d?.isJob }) !== "learn");
      }).catch(() => {});
  }, [goalId]);

  const load = useCallback(() => {
    setFailed(false);
    setCards(null);
    fetch(`/api/goals/${goalId}/feed${query ? `?${query}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { cards?: Card[]; reason?: Reason }) => { setReason(d.reason ?? null); setCards(Array.isArray(d.cards) ? withSims(d.cards) : []); })
      .catch(() => setFailed(true));
  }, [goalId, query]);
  useEffect(load, [load]);

  // Track dwell per card: 3s on screen records the view; leaving within 2s without interacting records `skip`.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !cards) return;
    root.focus({ preventScroll: true });
    const checked = new Set<string>();
    const skipped = new Set<string>();
    const enteredAt = new Map<string, number>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const itemId = el.dataset.itemId;
        if (e.intersectionRatio >= 0.6) { setCurrent(Number(el.dataset.idx)); el.classList.add("is-in"); }
        if (!itemId) continue;
        if (e.intersectionRatio >= 0.6) {
          enteredAt.set(itemId, performance.now());
          if (!timers.has(itemId)) timers.set(itemId, setTimeout(() => markViewed(itemId), 3000));
          if (!checked.has(itemId)) {
            checked.add(itemId);
            // Passive status check only (GET); a deep dive is never requested just because a card was seen.
            fetch(`/api/items/${itemId}/deepdive`).then((r) => (r.ok ? r.json() : null))
              .then((d: { status?: string } | null) => { if (d?.status === "ready") setDeepReady((s) => new Set(s).add(itemId)); })
              .catch(() => {});
          }
        } else if (enteredAt.has(itemId)) {
          const dwell = Math.round(performance.now() - (enteredAt.get(itemId) ?? 0));
          enteredAt.delete(itemId);
          clearTimeout(timers.get(itemId));
          timers.delete(itemId);
          if (dwell < 2000 && !skipped.has(itemId) && !viewedIds.current.has(itemId)) { skipped.add(itemId); send(itemId, "skip", dwell); }
        }
      }
    }, { root, threshold: 0.6 });
    ioRef.current = io;
    return () => { io.disconnect(); ioRef.current = null; timers.forEach((t) => clearTimeout(t)); };
  }, [cards, markViewed, send]);

  // Windowing swaps slots for cards (and back) as `current` moves; observe whatever is mounted now.
  // observe() is a no-op for elements already observed; detached ones are dropped so the observer doesn't pin them.
  const observed = useRef(new Set<Element>());
  useEffect(() => {
    const io = ioRef.current;
    const root = rootRef.current;
    if (!io || !root) return;
    for (const el of observed.current) if (!el.isConnected) { io.unobserve(el); observed.current.delete(el); }
    root.querySelectorAll("[data-idx]").forEach((el) => { io.observe(el); observed.current.add(el); });
  }, [cards, current]);

  // j/k, arrows, Page Up/Down and Space move one card; Home/End jump to the first/last card. Cards scroll internally,
  // so native keys would stay inside one. Ignored while typing, in a dialog, or (for Space) on a focused control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, dialog[open], [popover]")) return;
      if (e.key === " " && t.closest("button, a, summary, [role=button]")) return;
      const root = rootRef.current;
      if (!root) return;
      const behavior: ScrollBehavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        root.scrollTo({ top: e.key === "Home" ? 0 : root.scrollHeight, behavior });
        return;
      }
      const d = ["j", "ArrowDown", "PageDown"].includes(e.key) || (e.key === " " && !e.shiftKey) ? 1
        : ["k", "ArrowUp", "PageUp"].includes(e.key) || (e.key === " " && e.shiftKey) ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      root.scrollBy({ top: d * root.clientHeight, behavior });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const back = <Link className="btn" href={`/goals/${goalId}`}>Back to goal</Link>;
  const filterChip = (topic || fresh) && (
    <Link className="filter-chip" href={`/goals/${goalId}/feed`} data-testid="feed-filter" aria-label={`Filtered by ${topic ?? "new this month"}. Clear filter.`}>
      <span>{topic ?? "New this month"}</span><X size={14} aria-hidden="true" />
    </Link>
  );

  if (failed) {
    return (
      <div className="center">
        <div className="error-box" role="alert">
          <title>Feed unavailable · Primer</title>
          <h1>The feed did not load</h1>
          <p>The server or database did not answer.</p>
          <div className="row"><button className="btn" onClick={load}>Retry</button>{back}</div>
        </div>
      </div>
    );
  }
  if (!cards) return <div className="center" aria-busy="true"><div className="skeleton card-skel" /></div>;
  if (!cards.some((c) => c.kind === "item" || c.kind === "animation" || c.kind === "question")) {
    return (
      <div className="center" data-testid="feed-empty">
        <div className="empty">
          <title>{`${goalTitle || "Feed"} · Feed`}</title>
          <h1>{topic ? `Nothing new in “${topic}”` : fresh || reason === "none_fresh" ? "No new cards published this month"
            : reason === "empty" ? "No cards yet" : review ? "Nothing to review yet" : "You are all caught up"}</h1>
          <p className="muted">
            {reason === "empty" ? "Research is still preparing cards for this goal, or found nothing yet. Check the goal page."
              : topic || fresh || reason === "none_fresh" ? "Every card here is already seen, or nothing new was published. Try the full feed, or research more."
              : "You have seen everything collected for this goal so far. Review what you have seen, research more, or come back tomorrow."}
          </p>
          {filterChip}
          <div className="row">
            {(topic || fresh) && <Link className="btn primary" href={`/goals/${goalId}/feed`}>Open full feed</Link>}
            {reason !== "empty" && !review && <Link className="btn" href={`/goals/${goalId}/feed?review=1`} data-testid="review-btn"><RotateCcw size={16} aria-hidden="true" /> Review again</Link>}
            {back}
          </div>
        </div>
      </div>
    );
  }

  const total = cards.length;
  const firstQuestion = cards.findIndex((c) => c.kind === "question");
  const segmented = total <= 30;

  return (
    <>
      <header className="feed-top">
        <div className={segmented ? "story" : "story continuous"} aria-hidden="true">
          {segmented
            ? cards.map((_, i) => <i key={i} className={i < current ? "done" : i === current ? "on" : undefined} />)
            : <i className="on" style={{ width: `${((current + 1) / total) * 100}%` }} />}
        </div>
        <nav className="feed-nav" aria-label="Feed">
          <Link className="icon-btn" href={`/goals/${goalId}`} aria-label="Close and go back to goal"><X size={22} aria-hidden="true" /></Link>
          {filterChip}
          <span className="meta" aria-label={`Card ${current + 1} of ${total}`}>{current + 1} / {total}</span>
        </nav>
        <QaThrow />
        <title>{`${goalTitle || "Feed"} · Feed`}</title>
        <h1 className="sr-only">Learning feed{topic ? `: ${topic}` : fresh ? ": new this month" : review ? ": review" : ""}</h1>
      </header>
      <div className="feed" ref={rootRef} data-testid="feed" tabIndex={0} role="region"
        aria-label="Feed cards. Swipe, scroll, or press J and K to move between cards.">
        {cards.map((c, i) =>
          Math.abs(i - current) > WINDOW ? (
            <div key={`slot-${i}`} data-idx={i} className="card card-slot" aria-hidden="true" />
          ) : c.kind === "item" ? (
            <ItemCard key={c.item.id} idx={i} item={c.item as Item} post={post} goalId={goalId} deepReady={deepReady.has(c.item.id)} near={Math.abs(i - current) <= 1} memory={memory} />
          ) : c.kind === "quiz" ? (
            <QuizCard key={c.quizId} idx={i} card={c} goalId={goalId} onAnswered={onAnswered} memory={memory} />
          ) : c.kind === "question" ? (
            <QuestionSlide key={`q-${(c.question as { id?: string })?.id ?? i}`} idx={i} question={c.question} goalId={goalId} lead={hiring} intro={hiring && i === firstQuestion} />
          ) : c.kind === "sim" ? (
            <SimCard key={`sim-${c.sim}`} idx={i} sim={c.sim} />
          ) : c.kind === "animation" ? (
            <AnimationCard key={`anim-${c.animation?.id ?? i}`} idx={i} animation={c.animation} near={Math.abs(i - current) <= 1} />
          ) : (
            <section key={`end-${i}`} data-idx={i} className="card end-card" data-testid="session-end" aria-labelledby="end-h">
              <div className="card-body">
                <PartyPopper size={40} aria-hidden="true" className="end-icon" />
                <h2 id="end-h">Session done</h2>
                <div className="tally">
                  <div><strong>{viewed}</strong><span>{viewed === 1 ? "card" : "cards"}</span></div>
                  <div><strong>{quizzed}</strong><span>{quizzed === 1 ? "check" : "checks"}</span></div>
                </div>
                <p className="muted">The feed stops here on purpose. Short sessions on separate days stick better than one long scroll.</p>
                <div className="row">
                  <Link className="btn primary xl" href={`/goals/${goalId}`}>Back to goal</Link>
                  <Link className="btn xl" href={`/goals/${goalId}/feed?review=1`} data-testid="review-btn"><RotateCcw size={18} aria-hidden="true" /> Review again</Link>
                </div>
              </div>
            </section>
          ),
        )}
      </div>
    </>
  );
}

function Rail({ item, post, goalId, deepReady }: { item: Item; post: Post; goalId: string; deepReady: boolean }) {
  const [liked, setLiked] = useState(item.liked === true);
  const [saved, setSaved] = useState(item.saved === true);
  const toggleLike = () => { const v = !liked; setLiked(v); post(item.id, v ? "like" : "unlike"); };
  const toggleSave = () => { const v = !saved; setSaved(v); post(item.id, v ? "save" : "unsave"); };
  const [done, setDone] = useState<Partial<Record<Kind, boolean>>>({});
  const act = (kind: Kind) => {
    if (done[kind]) return;
    setDone((d) => ({ ...d, [kind]: true }));
    post(item.id, kind);
  };
  const menu = `more-${item.id}`;
  return (
    <div className="rail" role="toolbar" aria-label="Card actions" aria-orientation="vertical">
      <button className="rail-btn" data-testid="like-btn" aria-pressed={liked} onClick={toggleLike}>
        <Heart size={24} aria-hidden="true" fill={liked ? "currentColor" : "none"} /><span>{liked ? "Liked" : "Like"}</span>
      </button>
      <button className="rail-btn" data-testid="save-btn" aria-pressed={saved} onClick={toggleSave}>
        <Bookmark size={24} aria-hidden="true" fill={saved ? "currentColor" : "none"} /><span>{saved ? "Saved" : "Save"}</span>
      </button>
      <Link className="rail-btn" data-testid="go-deeper-btn" onClick={() => post(item.id, "view")} data-ready={deepReady ? "true" : undefined} href={`/learn/${item.id}?goal=${goalId}`}
        aria-label={deepReady ? "Go deeper: article ready" : "Go deeper"}>
        <span className="rail-icon"><BookOpen size={24} aria-hidden="true" />{deepReady && <i className="ready-dot" aria-hidden="true" />}</span>
        <span>{deepReady ? "Ready" : "Deeper"}</span>
      </Link>
      <button className="rail-btn" popoverTarget={menu} aria-label="More actions">
        <MoreHorizontal size={24} aria-hidden="true" /><span>More</span>
      </button>
      <div id={menu} popover="auto" className="menu rail-menu">
        <a className="menu-item" data-testid="source-btn" href={item.url} target="_blank" rel="noopener noreferrer"
          onClick={(e) => { post(item.id, "view"); (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.(); }}>
          <ExternalLink size={18} aria-hidden="true" /><span className="menu-text"><strong>Open original</strong><small>{sourceLabel(item)}</small></span>
        </a>
        <button className="menu-item" data-testid="report-btn" disabled={!!done.report} onClick={() => act("report")}>
          <Flag size={18} aria-hidden="true" /><span className="menu-text"><strong>{done.report ? "Reported" : "Report"}</strong><small>Wrong, broken or off-topic</small></span>
        </button>
      </div>
    </div>
  );
}

const ItemCard = memo(function ItemCard({ item, idx, post, goalId, deepReady, near, memory }: {
  item: Item; idx: number; post: Post; goalId: string; deepReady: boolean; near: boolean; memory: Memory;
}) {
  const points = strings(item.keyPoints, 4);
  const flow = strings(item.flow, 6);
  const title = clean(item.title);
  const summary = clean(item.summary);
  const learn = clean(item.learn);
  const keyIdea = clean(item.about) || (summary && summary !== title ? firstSentence(summary) : "");
  const isVideo = item.type === "video" && !!item.externalId;
  const isVisual = !isVideo && flow.length >= 2 && (item.role === "visual" || points.length === 0);
  const isResource = item.type === "resource";
  // ContentType "practice" (freeCodeCamp) may land in the shared types after this; compare loosely until then.
  const isPractice = (item.type as string) === "practice";
  const kind = isPractice ? "practice" : isVideo ? "video" : isVisual ? "visual" : isResource ? "resource" : "concept";

  return (
    <article className={`card card-${kind}`} data-idx={idx} data-testid="feed-card" data-item-id={item.id} data-type={item.type} data-kind={kind}
      aria-labelledby={`t-${item.id}`}>
      <div className="card-body">
        <p className="card-eyebrow">
          <span className="src">{sourceLabel(item)}</span>
          {item.topic && <span>{clean(item.topic)}</span>}
        </p>

        {isPractice ? (
          <Practice item={item} title={title} post={post} memory={memory} />
        ) : isVideo ? (
          <>
            <h2 id={`t-${item.id}`} className="card-title">{title}</h2>
            <div className="video-frame">
              {near && <iframe src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.externalId ?? "")}?rel=0&playsinline=1`}
                title={`Video: ${title}`} width={360} height={640} loading="lazy"
                allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
            </div>
            {keyIdea && <p className="card-sub">{keyIdea}</p>}
            <Lesson memory={memory} itemId={item.id} points={points} summary="" post={post} />
          </>
        ) : isVisual ? (
          <>
            <p className="kicker">How it works</p>
            <h2 id={`t-${item.id}`} className="card-title">{title}</h2>
            <FlowChart steps={flow} label={`Steps: ${title}`} />
            <div className="row"><FlowDialogButton steps={flow} title={title} id={item.id} /></div>
            <Lesson memory={memory} itemId={item.id} points={[]} summary="" post={post} />
          </>
        ) : (
          <>
            {isResource && <p className="kicker">Explore later</p>}
            <h2 id={`t-${item.id}`} className={keyIdea && !isResource ? "card-title small" : "card-title"}>{title}</h2>
            {keyIdea && !isResource && <p className="key-idea">{keyIdea}</p>}
            {learn && <p className="card-sub"><Check size={16} aria-hidden="true" /> {learn}</p>}
            {flow.length >= 2 && <div className="row"><FlowDialogButton steps={flow} title={title} id={item.id} /></div>}
            {(points.length > 0 || !isResource) && (
              <Lesson memory={memory} itemId={item.id} points={points} summary={points.length ? "" : keyIdea ? "" : summary} post={post} />
            )}
          </>
        )}
      </div>
      <Rail item={item} post={post} goalId={goalId} deepReady={deepReady} />
    </article>
  );
});

// A hands-on exercise hosted elsewhere: open it in a new tab, then mark it done here (a got_it).
function Practice({ item, title, post, memory }: { item: Item; title: string; post: Post; memory: Memory }) {
  const [done, setDone] = useState(memory.get(`practice:${item.id}`) === true);
  // The eyebrow already shows the topic; a fuller path (if the backend sends one) goes under the title.
  const path = clean((item as { topicPath?: unknown }).topicPath as string);
  const attr = (item as { attribution?: unknown }).attribution;
  const host = typeof attr === "string" && attr.trim() ? attr : "freeCodeCamp";
  const safe = /^https:\/\//.test(item.url) ? item.url : undefined;
  return (
    <div className="practice" data-testid="practice-card">
      <p className="kicker"><Code size={16} aria-hidden="true" /> Practice</p>
      <h2 id={`t-${item.id}`} className="card-title">{title}</h2>
      {path && path !== clean(item.topic) && <p className="card-sub">{path}</p>}
      <p className="muted">Hands-on exercise on {clean(host)}</p>
      <div className="lesson-actions">
        {safe && (
          <a className="btn primary lg" data-testid="practice-start" href={safe} target="_blank" rel="noopener noreferrer" onClick={() => post(item.id, "view")}>
            Start practice <ExternalLink size={16} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {done ? (
          <p className="lesson-done" role="status"><Check size={18} aria-hidden="true" /> Marked as done.</p>
        ) : (
          <button className="btn lg" data-testid="practice-done" onClick={() => { setDone(true); memory.set(`practice:${item.id}`, true); post(item.id, "got_it"); }}>Done</button>
        )}
      </div>
    </div>
  );
}

type Verdict = "got_it" | "not_yet" | null;
function Lesson({ itemId, points, summary, post, memory }: { itemId: string; points: string[]; summary: string; post: Post; memory: Memory }) {
  const saved = memory.get(`lesson:${itemId}`) as { step: number; verdict: Verdict } | undefined;
  const [step, setStep] = useState(saved?.step ?? 0);
  const [verdict, setVerdict] = useState<Verdict>(saved?.verdict ?? null);
  useEffect(() => { memory.set(`lesson:${itemId}`, { step, verdict }); }, [memory, itemId, step, verdict]);
  const gotItRef = useRef<HTMLButtonElement>(null);
  const atEnd = points.length === 0 || step === points.length - 1;
  // The Next button disappears on the last point; hand focus to Got it instead of losing it.
  // Skipped on mount: a remounted card (windowing) must not grab focus and scroll the feed.
  const stepped = useRef(false);
  useEffect(() => { if (stepped.current && step > 0 && step === points.length - 1) gotItRef.current?.focus(); }, [step, points.length]);
  const mark = (v: "got_it" | "not_yet") => { if (verdict) return; setVerdict(v); post(itemId, v); };

  return (
    <div className="lesson">
      {points.length > 0 ? (
        <>
          <div className="segments" aria-hidden="true">
            {points.map((_, i) => <i key={i} className={i <= step ? "on" : undefined} />)}
          </div>
          <div aria-live="polite" className="key-point-live">
            <p key={step} className="key-point" data-testid="key-point">
              <span className="sr-only">Point {step + 1} of {points.length}: </span>{points[step]}
            </p>
          </div>
        </>
      ) : summary ? <p className="card-summary">{summary}</p> : null}
      <div className="lesson-actions">
        {!atEnd ? (
          <button className="btn primary lg" data-testid="next-point-btn" onClick={() => { stepped.current = true; post(itemId, "view"); setStep((s) => Math.min(s + 1, points.length - 1)); }}>
            Next point <span className="meta-inline">{step + 1}/{points.length}</span>
          </button>
        ) : verdict ? (
          <p className="lesson-done" role="status">
            <Check size={18} aria-hidden="true" /> {verdict === "got_it" ? "Nice. Marked as understood." : "Noted. Deeper has the full explanation."}
          </p>
        ) : (
          <div className="verdict-row" role="group" aria-label="Did this make sense?">
            <button ref={gotItRef} className="btn primary lg" data-testid="got-it-btn" onClick={() => mark("got_it")}>Got it</button>
            <button className="btn lg" data-testid="not-yet-btn" onClick={() => mark("not_yet")}>Not yet</button>
          </div>
        )}
      </div>
    </div>
  );
}

const AnimationCard = memo(function AnimationCard({ idx, animation, near }: { idx: number; animation: Animation; near: boolean }) {
  const scene = animation?.scene;
  return (
    <section className="card card-animation" data-idx={idx} data-testid="feed-card" data-kind="animation" aria-labelledby={`a-${idx}`}>
      <div className="card-body">
        <p className="card-eyebrow"><span className="src">Explainer</span>{animation?.topic && <span>{clean(animation.topic)}</span>}</p>
        <h2 id={`a-${idx}`} className="card-title">{clean(animation?.title ?? scene?.title) || "Explainer"}</h2>
        {animation?.videoUrl ? (
          <div className="video-frame">
            {near && <video src={animation.videoUrl} controls playsInline preload="metadata" width={360} height={640} />}
          </div>
        ) : scene && Array.isArray(scene.elements) ? (
          <SceneRenderer scene={scene} />
        ) : (
          <p className="muted">This explainer could not be shown.</p>
        )}
      </div>
    </section>
  );
});

// Rendered (within the window) counts as shown: it will not be injected again this session.
const SimCard = memo(function SimCard({ idx, sim }: { idx: number; sim: SimId }) {
  useEffect(() => {
    const seen = simsSeen();
    if (!seen.includes(sim)) try { sessionStorage.setItem(SIM_SEEN, JSON.stringify([...seen, sim])); } catch { /* private mode */ }
  }, [sim]);
  return (
    <section className="card card-sim" data-idx={idx} data-kind="sim" aria-label="Simulation">
      <div className="card-body"><Sim id={sim} /></div>
    </section>
  );
});

// On job and interview goals each topic opens with its question: answer first, then the cards that explain it.
const QuestionSlide = memo(function QuestionSlide({ idx, question, goalId, lead, intro }: { idx: number; question: unknown; goalId: string; lead?: boolean; intro?: boolean }) {
  const q = readQuestion(question);
  return (
    <section className={lead ? "card card-question q-lead" : "card card-question"} data-idx={idx} data-testid="feed-card" data-kind="question" aria-labelledby={`iq-${idx}`}>
      <div className="card-body">
        {intro && <p className="q-intro" data-testid="session-intro">Interviews test recall: try each question before reading the answer.</p>}
        <p className="kicker">{lead ? <span className="q-lead-tag">Answer first</span> : "Interview practice"}</p>
        {q ? <QuestionCard q={q} goalId={goalId} titleId={`iq-${idx}`} /> : <h2 id={`iq-${idx}`} className="muted">This question could not be shown.</h2>}
      </div>
    </section>
  );
});

type QuizResult = { correct: boolean; answerIndex: number; explanation: string };
const QuizCard = memo(function QuizCard({ card, idx, goalId, onAnswered, memory }: {
  card: Extract<FeedCard, { kind: "quiz" }>; idx: number; goalId: string; onAnswered: () => void; memory: Memory;
}) {
  const saved = memory.get(`quiz:${card.quizId}`) as { picked: number; result: QuizResult } | undefined;
  const [picked, setPicked] = useState<number | null>(saved?.picked ?? null);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<QuizResult | null>(saved?.result ?? null);

  async function answer(i: number) {
    if (picked !== null) return;
    setPicked(i);
    setFailed(false);
    try {
      const r = await fetch(`/api/quiz/${card.quizId}/answer`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goalId, choiceIndex: i }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const res = (await r.json()) as QuizResult;
      memory.set(`quiz:${card.quizId}`, { picked: i, result: res });
      setResult(res);
      onAnswered();
    } catch {
      setPicked(null);
      setFailed(true);
    }
  }

  return (
    <section className="card card-quiz" data-idx={idx} data-testid="feed-card" data-kind="quiz" aria-labelledby={`q-${card.quizId}`}>
      <div className="card-body">
        <p className="kicker">Quick check</p>
        <h2 id={`q-${card.quizId}`} className="card-title">{clean(card.question)}</h2>
        <div className="choices" role="group" aria-label="Answer choices">
          {card.choices.map((ch, i) => {
            const isRight = result !== null && i === result.answerIndex;
            const isWrongPick = result !== null && i === picked && !result.correct;
            return (
              <button key={i} data-testid={`quiz-choice-${i}`} disabled={picked !== null}
                className={isRight ? "choice correct" : isWrongPick ? "choice wrong" : "choice"} onClick={() => answer(i)}>
                <span className="choice-key" aria-hidden="true">{isRight ? <Check size={16} strokeWidth={3} /> : isWrongPick ? <X size={16} strokeWidth={3} /> : String.fromCharCode(65 + i)}</span>
                <span>{clean(ch)}</span>
                {isRight && <span className="sr-only">(correct answer)</span>}
                {isWrongPick && <span className="sr-only">(your answer, incorrect)</span>}
              </button>
            );
          })}
        </div>
        {failed && <p className="error" role="alert">Could not save your answer. Pick again.</p>}
        {result && (
          <div className={`verdict ${result.correct ? "ok" : "bad"}`} data-testid="quiz-result" aria-live="polite">
            <strong>{result.correct ? "Correct" : "Not quite"}</strong>
            {result.explanation && <p>{clean(result.explanation)}</p>}
          </div>
        )}
      </div>
    </section>
  );
});
