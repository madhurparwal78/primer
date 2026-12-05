"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { FeedCandidate, FeedCard } from "@/lib/types";

type Kind = "view" | "like" | "save" | "skip" | "report";
type Post = (itemId: string, kind: Kind, dwellMs?: number) => void;
// The backend may add license/attribution to feed items; read them if present.
type Item = FeedCandidate & { license?: string | null; attribution?: string | null };

const TYPE_LABEL: Record<FeedCandidate["type"], string> = {
  paper: "Paper", video: "Video", news: "News", article: "Article", resource: "Curated",
};

function sourceLabel(it: Item): string {
  if (it.source === "arxiv") return it.externalId ? `arXiv:${it.externalId}` : "arXiv";
  if (it.source === "hn") return "Hacker News";
  if (it.source === "youtube") return "YouTube";
  if (it.source.startsWith("github:")) return it.source.slice("github:".length);
  try { return new URL(it.url).hostname.replace(/^www\./, ""); } catch { return it.source; }
}

function badge(it: Item): string {
  if (it.type === "paper" && it.source === "arxiv") return "Paper · arXiv";
  if (it.type === "resource") return `Curated · ${it.attribution ?? `via ${sourceLabel(it)}`}`;
  return TYPE_LABEL[it.type];
}

export default function FeedPage() {
  const { id: goalId } = useParams<{ id: string }>();
  const [cards, setCards] = useState<FeedCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [current, setCurrent] = useState(0);
  const [viewed, setViewed] = useState(0);
  const [quizzed, setQuizzed] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const post: Post = useCallback((itemId, kind, dwellMs) => {
    fetch("/api/interactions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goalId, itemId, kind, dwellMs }),
      keepalive: true,
    }).catch(() => {});
  }, [goalId]);

  const load = useCallback(() => {
    setFailed(false);
    setCards(null);
    fetch(`/api/goals/${goalId}/feed`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { cards?: FeedCard[] }) => setCards(d.cards ?? []))
      .catch(() => setFailed(true));
  }, [goalId]);
  useEffect(load, [load]);

  // One `view` per item card on first ≥60% visibility; on leave, dwell < 2s also records `skip`.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !cards) return;
    const seen = new Set<string>();
    const skipped = new Set<string>();
    const enteredAt = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const itemId = el.dataset.itemId;
        if (e.intersectionRatio >= 0.6) setCurrent(Number(el.dataset.idx));
        if (!itemId) continue;
        if (e.intersectionRatio >= 0.6) {
          enteredAt.set(itemId, performance.now());
          if (!seen.has(itemId)) {
            seen.add(itemId);
            setViewed(seen.size);
            post(itemId, "view");
          }
        } else if (enteredAt.has(itemId)) {
          const dwell = Math.round(performance.now() - (enteredAt.get(itemId) ?? 0));
          enteredAt.delete(itemId);
          if (dwell < 2000 && !skipped.has(itemId)) {
            skipped.add(itemId);
            post(itemId, "skip", dwell);
          }
        }
      }
    }, { root, threshold: 0.6 });
    root.querySelectorAll("[data-idx]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [cards, post]);

  const back = <Link className="btn" href={`/goals/${goalId}`}>Back to goal</Link>;

  if (failed) {
    return (
      <div className="center">
        <div className="error-box" role="alert">
          <h1>The feed did not load</h1>
          <p>The server or database did not answer.</p>
          <div className="row"><button onClick={load}>Retry</button>{back}</div>
        </div>
      </div>
    );
  }
  if (!cards) return <div className="center"><p className="status" aria-busy="true">Arranging today&apos;s cards…</p></div>;
  if (!cards.some((c) => c.kind === "item")) {
    return (
      <div className="center" data-testid="feed-empty">
        <div>
          <h1>Nothing new to read</h1>
          <p className="lede">You have seen everything collected for this goal, or research has not run yet. Run research on the goal page, or come back after the library grows.</p>
          {back}
        </div>
      </div>
    );
  }

  const total = cards.length;
  const pad = (n: number) => String(n).padStart(2, "0");

  return (
    <>
      <header className="feed-bar">
        <nav aria-label="Feed">
          <Link className="btn" href={`/goals/${goalId}`} aria-label="Back to goal">
            <span aria-hidden="true">←</span> Goal
          </Link>
        </nav>
        <h1 className="sr-only">Learning feed</h1>
        <span className="folio" aria-label={`Card ${current + 1} of ${total}`}>{pad(current + 1)} / {pad(total)}</span>
      </header>
      <div className="feed" ref={rootRef} data-testid="feed" tabIndex={0} role="region" aria-label="Feed cards. Scroll or use Page Down for the next card.">
        {cards.map((c, i) =>
          c.kind === "item" ? (
            <ItemCard key={c.item.id} idx={i} item={c.item} post={post} />
          ) : c.kind === "quiz" ? (
            <QuizCard key={c.quizId} idx={i} card={c} goalId={goalId} onAnswered={() => setQuizzed((n) => n + 1)} />
          ) : (
            <section key={`end-${i}`} data-idx={i} className="card end-card" data-testid="session-end" aria-labelledby="end-h">
              <p className="quiz-label">End of session</p>
              <h2 id="end-h">Session done. Come back tomorrow.</h2>
              <div className="tally">
                <div><strong>{viewed}</strong><span>viewed</span></div>
                <div><strong>{quizzed}</strong><span>quizzed</span></div>
              </div>
              <p className="lede">The feed stops here on purpose. Spaced, short sessions stick better than one long scroll.</p>
              <div><Link className="btn primary" href={`/goals/${goalId}`}>Back to goal</Link></div>
            </section>
          ),
        )}
      </div>
    </>
  );
}

function ItemCard({ item, idx, post }: { item: Item; idx: number; post: Post }) {
  const [done, setDone] = useState<Partial<Record<Kind, boolean>>>({});
  const act = (kind: Kind) => {
    if (done[kind]) return;
    setDone((d) => ({ ...d, [kind]: true }));
    post(item.id, kind);
  };
  const date = item.publishedAt?.slice(0, 10);
  // Curated summaries are often "<section path>: <title>"; split that out so the title is not repeated.
  const trim = (s: string) => s.replace(/^[\s:>·.,-]+|[\s:>·.,-]+$/g, "");
  const at = item.summary.indexOf(item.title);
  const section = at > 0 ? trim(item.summary.slice(0, at)) : "";
  const rest = at >= 0 ? trim(item.summary.slice(at + item.title.length)) : item.summary.trim();
  const summary = rest.length >= 12 ? rest : "";
  const license = item.license?.trim();
  const realLicense = license && !/^links only$/i.test(license) ? license : "";

  return (
    <article className="card" data-idx={idx} data-testid="feed-card" data-item-id={item.id} data-type={item.type} aria-labelledby={`t-${item.id}`}>
      <div className="card-meta">
        <span className="tag tag-accent">{badge(item)}</span>
        {item.topic && <span className="tag">{item.topic}</span>}
      </div>
      <h2 id={`t-${item.id}`}>{item.title}</h2>
      <p className="cite">
        {item.type !== "resource" && <span>{sourceLabel(item)}</span>}
        {section && section !== item.topic && <span>{section}</span>}
        {date && <span>{date}</span>}
        {item.difficulty && <span>{item.difficulty}</span>}
      </p>
      {item.type === "video" && item.externalId && (
        <div className="video-wrap">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.externalId)}`}
            title={`Video: ${item.title}`}
            width={448}
            height={252}
            loading="lazy"
            allow="encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      )}
      {summary && <p className="summary">{summary}</p>}
      {item.type === "paper" && (
        <p><a href={item.url} target="_blank" rel="noopener noreferrer">Read abstract</a></p>
      )}
      {realLicense && (
        <p className="rights">
          License: {realLicense}
          {item.attribution && item.type !== "resource" ? ` · ${item.attribution}` : ""}
        </p>
      )}
      <div className="card-actions">
        <button data-testid="like-btn" aria-pressed={!!done.like} onClick={() => act("like")}>{done.like ? "Liked" : "Like"}</button>
        <button data-testid="save-btn" aria-pressed={!!done.save} onClick={() => act("save")}>{done.save ? "Saved" : "Save"}</button>
        {/* ↗ marks the one control that leaves the app for another site. */}
        <a className="btn" data-testid="source-btn" href={item.url} target="_blank" rel="noopener noreferrer"
          aria-label={`Source: open ${sourceLabel(item)} in a new tab`}>
          Source <span aria-hidden="true">↗</span>
        </a>
        <button data-testid="report-btn" disabled={!!done.report} onClick={() => act("report")}>
          {done.report ? "Reported" : "Report"}
        </button>
      </div>
    </article>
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
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goalId, choiceIndex: i }),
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
    <section className="card" data-idx={idx} data-testid="feed-card" data-kind="quiz" aria-labelledby={`q-${card.quizId}`}>
      <p className="quiz-label">Recall check</p>
      <h2 id={`q-${card.quizId}`}>{card.question}</h2>
      <div className="choices" role="group" aria-label="Answer choices">
        {card.choices.map((ch, i) => {
          const isRight = result !== null && i === result.answerIndex;
          const isWrongPick = result !== null && i === picked && !result.correct;
          return (
            <button
              key={i}
              data-testid={`quiz-choice-${i}`}
              disabled={picked !== null}
              className={isRight ? "correct" : isWrongPick ? "wrong" : undefined}
              onClick={() => answer(i)}
            >
              <span className="mark" aria-hidden="true">{isRight ? "✓" : isWrongPick ? "✗" : String.fromCharCode(65 + i)}</span>
              <span>{ch}</span>
              {isRight && <span className="sr-only">(correct answer)</span>}
              {isWrongPick && <span className="sr-only">(your answer, incorrect)</span>}
            </button>
          );
        })}
      </div>
      {failed && <p className="error" role="alert">Could not save your answer. Pick again.</p>}
      {result && (
        <div data-testid="quiz-result" aria-live="polite">
          <p className={`verdict ${result.correct ? "ok" : "bad"}`}>{result.correct ? "Correct." : "Not quite."}</p>
          {result.explanation && <p className="explanation">{result.explanation}</p>}
        </div>
      )}
    </section>
  );
}
