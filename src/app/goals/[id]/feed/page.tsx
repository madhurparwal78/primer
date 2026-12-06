"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Bookmark, BookOpen, Check, ExternalLink, Flag, Heart, MoreHorizontal, PartyPopper, X } from "lucide-react";
import type { Animation, CardRole, FeedCandidate, FeedCard } from "@/lib/types";
import { FlowChart, FlowDialogButton } from "@/components/flow-diagram";
import { SceneRenderer } from "@/components/scene-renderer";
import { sourceLabel } from "@/components/source-label";

type Kind = "view" | "like" | "save" | "skip" | "report" | "got_it" | "not_yet";
type Post = (itemId: string, kind: Kind, dwellMs?: number) => void;
// Backend fields that may not be present on older rows or before the backend change lands.
type Item = FeedCandidate & { role?: CardRole | null; keyPoints?: unknown; flow?: unknown };
type Card = FeedCard | { kind: "animation"; animation: Animation };

const strings = (v: unknown, max: number) =>
  Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && p.trim() !== "").slice(0, max) : [];
const firstSentence = (s: string) => (s.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? s).trim();

export default function FeedPage() {
  const { id: goalId } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const topic = sp.get("topic");
  const fresh = sp.get("fresh") === "1";
  const query = new URLSearchParams({ ...(topic ? { topic } : {}), ...(fresh ? { fresh: "1" } : {}) }).toString();
  const [cards, setCards] = useState<Card[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(0);
  const [viewed, setViewed] = useState(0);
  const [quizzed, setQuizzed] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const post: Post = useCallback((itemId, kind, dwellMs) => {
    fetch("/api/interactions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ goalId, itemId, kind, dwellMs }), keepalive: true,
    }).catch(() => {});
  }, [goalId]);

  const load = useCallback(() => {
    setFailed(false);
    setCards(null);
    fetch(`/api/goals/${goalId}/feed${query ? `?${query}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { cards?: Card[] }) => setCards(Array.isArray(d.cards) ? d.cards : []))
      .catch(() => setFailed(true));
  }, [goalId, query]);
  useEffect(load, [load]);

  // One `view` per item card on first >=60% visibility; leaving within 2s also records `skip`.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !cards) return;
    root.focus({ preventScroll: true });
    const seen = new Set<string>();
    const skipped = new Set<string>();
    const enteredAt = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const itemId = el.dataset.itemId;
        if (e.intersectionRatio >= 0.6) { setCurrent(Number(el.dataset.idx)); el.classList.add("is-in"); }
        if (!itemId) continue;
        if (e.intersectionRatio >= 0.6) {
          enteredAt.set(itemId, performance.now());
          if (!seen.has(itemId)) { seen.add(itemId); setViewed(seen.size); post(itemId, "view"); }
        } else if (enteredAt.has(itemId)) {
          const dwell = Math.round(performance.now() - (enteredAt.get(itemId) ?? 0));
          enteredAt.delete(itemId);
          if (dwell < 2000 && !skipped.has(itemId)) { skipped.add(itemId); post(itemId, "skip", dwell); }
        }
      }
    }, { root, threshold: 0.6 });
    root.querySelectorAll("[data-idx]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [cards, post]);

  // j/k, arrows and Page Up/Down move one card (cards scroll internally, so native PageDown would stay inside one),
  // unless the reader is typing or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, dialog[open]")) return;
      const d = ["j", "ArrowDown", "PageDown"].includes(e.key) ? 1 : ["k", "ArrowUp", "PageUp"].includes(e.key) ? -1 : 0;
      const root = rootRef.current;
      if (!d || !root) return;
      e.preventDefault();
      root.scrollBy({ top: d * root.clientHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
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
          <h1>The feed did not load</h1>
          <p>The server or database did not answer.</p>
          <div className="row"><button className="btn" onClick={load}>Retry</button>{back}</div>
        </div>
      </div>
    );
  }
  if (!cards) return <div className="center" aria-busy="true"><div className="skeleton card-skel" /></div>;
  if (!cards.some((c) => c.kind === "item" || c.kind === "animation")) {
    return (
      <div className="center" data-testid="feed-empty">
        <div className="empty">
          <h1>{topic ? `Nothing new in “${topic}”` : fresh ? "Nothing new this month" : "You are all caught up"}</h1>
          <p className="muted">
            {topic || fresh ? "Every card here is already seen. Try the full feed, or research more for newer material."
              : "You have seen everything collected for this goal so far. Research more on the goal page, or come back tomorrow."}
          </p>
          {filterChip}
          <div className="row">
            {(topic || fresh) && <Link className="btn primary" href={`/goals/${goalId}/feed`}>Open full feed</Link>}
            {back}
          </div>
        </div>
      </div>
    );
  }

  const total = cards.length;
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
        <h1 className="sr-only">Learning feed{topic ? `: ${topic}` : fresh ? ": new this month" : ""}</h1>
      </header>
      <div className="feed" ref={rootRef} data-testid="feed" tabIndex={0} role="region"
        aria-label="Feed cards. Swipe, scroll, or press J and K to move between cards.">
        {cards.map((c, i) =>
          c.kind === "item" ? (
            <ItemCard key={c.item.id} idx={i} item={c.item as Item} post={post} goalId={goalId} />
          ) : c.kind === "quiz" ? (
            <QuizCard key={c.quizId} idx={i} card={c} goalId={goalId} onAnswered={() => setQuizzed((n) => n + 1)} />
          ) : c.kind === "animation" ? (
            <AnimationCard key={`anim-${c.animation?.id ?? i}`} idx={i} animation={c.animation} />
          ) : (
            <section key={`end-${i}`} data-idx={i} className="card end-card" data-testid="session-end" aria-labelledby="end-h">
              <div className="card-body">
                <PartyPopper size={40} aria-hidden="true" className="end-icon" />
                <h2 id="end-h">Session done</h2>
                <div className="tally">
                  <div><strong>{viewed}</strong><span>cards</span></div>
                  <div><strong>{quizzed}</strong><span>checks</span></div>
                </div>
                <p className="muted">The feed stops here on purpose. Short sessions on separate days stick better than one long scroll.</p>
                <Link className="btn primary xl" href={`/goals/${goalId}`}>Back to goal</Link>
              </div>
            </section>
          ),
        )}
      </div>
    </>
  );
}

function Rail({ item, post, goalId }: { item: Item; post: Post; goalId: string }) {
  const [done, setDone] = useState<Partial<Record<Kind, boolean>>>({});
  const act = (kind: Kind) => {
    if (done[kind]) return;
    setDone((d) => ({ ...d, [kind]: true }));
    post(item.id, kind);
  };
  const menu = `more-${item.id}`;
  return (
    <div className="rail" role="toolbar" aria-label="Card actions" aria-orientation="vertical">
      <button className="rail-btn" data-testid="like-btn" aria-pressed={!!done.like} onClick={() => act("like")}>
        <Heart size={24} aria-hidden="true" fill={done.like ? "currentColor" : "none"} /><span>{done.like ? "Liked" : "Like"}</span>
      </button>
      <button className="rail-btn" data-testid="save-btn" aria-pressed={!!done.save} onClick={() => act("save")}>
        <Bookmark size={24} aria-hidden="true" fill={done.save ? "currentColor" : "none"} /><span>{done.save ? "Saved" : "Save"}</span>
      </button>
      <Link className="rail-btn" data-testid="go-deeper-btn" href={`/learn/${item.id}?goal=${goalId}`}>
        <BookOpen size={24} aria-hidden="true" /><span>Deeper</span>
      </Link>
      <button className="rail-btn" popoverTarget={menu} aria-label="More actions">
        <MoreHorizontal size={24} aria-hidden="true" /><span>More</span>
      </button>
      <div id={menu} popover="auto" className="menu rail-menu">
        <a className="menu-item" data-testid="source-btn" href={item.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={18} aria-hidden="true" /><span className="menu-text"><strong>Open original</strong><small>{sourceLabel(item)}</small></span>
        </a>
        <button className="menu-item" data-testid="report-btn" disabled={!!done.report} onClick={() => act("report")}>
          <Flag size={18} aria-hidden="true" /><span className="menu-text"><strong>{done.report ? "Reported" : "Report"}</strong><small>Wrong, broken or off-topic</small></span>
        </button>
      </div>
    </div>
  );
}

function ItemCard({ item, idx, post, goalId }: { item: Item; idx: number; post: Post; goalId: string }) {
  const points = strings(item.keyPoints, 4);
  const flow = strings(item.flow, 6);
  const summary = (item.summary ?? "").trim();
  const keyIdea = item.about?.trim() || (summary && summary !== item.title ? firstSentence(summary) : "");
  const isVideo = item.type === "video" && !!item.externalId;
  const isVisual = !isVideo && flow.length >= 2 && (item.role === "visual" || points.length === 0);
  const isResource = item.type === "resource";
  const kind = isVideo ? "video" : isVisual ? "visual" : isResource ? "resource" : "concept";

  return (
    <article className={`card card-${kind}`} data-idx={idx} data-testid="feed-card" data-item-id={item.id} data-type={item.type} data-kind={kind}
      aria-labelledby={`t-${item.id}`}>
      <div className="card-body">
        <p className="card-eyebrow">
          <span className="src">{sourceLabel(item)}</span>
          {item.topic && <span>{item.topic}</span>}
        </p>

        {isVideo ? (
          <>
            <h2 id={`t-${item.id}`} className="card-title">{item.title}</h2>
            <div className="video-frame">
              <iframe src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.externalId ?? "")}?rel=0&playsinline=1`}
                title={`Video: ${item.title}`} width={360} height={640} loading="lazy"
                allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
            </div>
            {keyIdea && <p className="card-sub">{keyIdea}</p>}
            <Lesson itemId={item.id} points={points} summary="" post={post} />
          </>
        ) : isVisual ? (
          <>
            <p className="kicker">How it works</p>
            <h2 id={`t-${item.id}`} className="card-title">{item.title}</h2>
            <FlowChart steps={flow} label={`Steps: ${item.title}`} />
            <div className="row"><FlowDialogButton steps={flow} title={item.title} id={item.id} /></div>
            <Lesson itemId={item.id} points={[]} summary="" post={post} />
          </>
        ) : (
          <>
            {isResource && <p className="kicker">Explore later</p>}
            <h2 id={`t-${item.id}`} className={keyIdea && !isResource ? "card-title small" : "card-title"}>{item.title}</h2>
            {keyIdea && !isResource && <p className="key-idea">{keyIdea}</p>}
            {item.learn && <p className="card-sub"><Check size={16} aria-hidden="true" /> {item.learn}</p>}
            {flow.length >= 2 && <div className="row"><FlowDialogButton steps={flow} title={item.title} id={item.id} /></div>}
            {(points.length > 0 || !isResource) && (
              <Lesson itemId={item.id} points={points} summary={points.length ? "" : keyIdea ? "" : summary} post={post} />
            )}
          </>
        )}
      </div>
      <Rail item={item} post={post} goalId={goalId} />
    </article>
  );
}

function Lesson({ itemId, points, summary, post }: { itemId: string; points: string[]; summary: string; post: Post }) {
  const [step, setStep] = useState(0);
  const [verdict, setVerdict] = useState<"got_it" | "not_yet" | null>(null);
  const gotItRef = useRef<HTMLButtonElement>(null);
  const atEnd = points.length === 0 || step === points.length - 1;
  // The Next button disappears on the last point; hand focus to Got it instead of losing it.
  useEffect(() => { if (step > 0 && step === points.length - 1) gotItRef.current?.focus(); }, [step, points.length]);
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
          <button className="btn primary lg" data-testid="next-point-btn" onClick={() => setStep((s) => Math.min(s + 1, points.length - 1))}>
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

function AnimationCard({ idx, animation }: { idx: number; animation: Animation }) {
  const scene = animation?.scene;
  return (
    <section className="card card-animation" data-idx={idx} data-testid="feed-card" data-kind="animation" aria-labelledby={`a-${idx}`}>
      <div className="card-body">
        <p className="card-eyebrow"><span className="src">Explainer</span>{animation?.topic && <span>{animation.topic}</span>}</p>
        <h2 id={`a-${idx}`} className="card-title">{animation?.title ?? scene?.title ?? "Explainer"}</h2>
        {animation?.videoUrl ? (
          <div className="video-frame">
            <video src={animation.videoUrl} controls playsInline preload="metadata" width={360} height={640} />
          </div>
        ) : scene && Array.isArray(scene.elements) ? (
          <SceneRenderer scene={scene} />
        ) : (
          <p className="muted">This explainer could not be shown.</p>
        )}
      </div>
    </section>
  );
}

function QuizCard({ card, idx, goalId, onAnswered }: {
  card: Extract<FeedCard, { kind: "quiz" }>; idx: number; goalId: string; onAnswered: () => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<{ correct: boolean; answerIndex: number; explanation: string } | null>(null);

  async function answer(i: number) {
    if (picked !== null) return;
    setPicked(i);
    setFailed(false);
    try {
      const r = await fetch(`/api/quiz/${card.quizId}/answer`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goalId, choiceIndex: i }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setResult((await r.json()) as { correct: boolean; answerIndex: number; explanation: string });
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
        <h2 id={`q-${card.quizId}`} className="card-title">{card.question}</h2>
        <div className="choices" role="group" aria-label="Answer choices">
          {card.choices.map((ch, i) => {
            const isRight = result !== null && i === result.answerIndex;
            const isWrongPick = result !== null && i === picked && !result.correct;
            return (
              <button key={i} data-testid={`quiz-choice-${i}`} disabled={picked !== null}
                className={isRight ? "choice correct" : isWrongPick ? "choice wrong" : "choice"} onClick={() => answer(i)}>
                <span className="choice-key" aria-hidden="true">{isRight ? <Check size={16} strokeWidth={3} /> : isWrongPick ? <X size={16} strokeWidth={3} /> : String.fromCharCode(65 + i)}</span>
                <span>{ch}</span>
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
            {result.explanation && <p>{result.explanation}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
