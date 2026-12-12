"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import type { DeepDive, FeedCandidate } from "@/lib/types";
import { MermaidDiagram } from "@/components/mermaid-diagram";
import { sourceLabel } from "@/components/source-label";
import type { PlayerSlide } from "@/components/slide-player";
import { clean, cleanAll } from "@/components/text";
import { QaThrow } from "@/components/error-view";
import { readVideo, videoBusy } from "@/components/video-status";
import { httpHref } from "@/lib/safe-url";
import { PageGuide } from "@/components/page-guide";

// The player and scene engine (KaTeX) are split out of the first load; the stage-sized skeleton avoids a layout jump.
const SlidePlayer = dynamic(() => import("@/components/slide-player").then((m) => m.SlidePlayer), {
  ssr: false, loading: () => <div className="skeleton stage" aria-hidden="true" />,
});
const SceneRenderer = dynamic(() => import("@/components/scene-renderer").then((m) => m.SceneRenderer), { ssr: false });

type Status = "none" | "queued" | "running" | "ready" | "failed";

// Older articles have no slides: derive one title slide plus one slide per "## " section (first two sentences).
function slidesFromArticle(a: DeepDive): PlayerSlide[] {
  const sections = a.markdown.split(/^##\s+/m).slice(1).map((sec) => {
    const [head, ...body] = sec.split("\n");
    const text = body.map((l) => l.replace(/^\s*(?:\d+[.)]|[-*+])\s+/, "")).join(" ").replace(/\[(\d+)\]/g, "").replace(/[*_`>#-]/g, " ").replace(/\s+/g, " ").trim();
    return { title: head.trim(), points: (text.match(/[^.!?]+[.!?]/g) ?? [text]).slice(0, 2).map((x) => x.trim()).filter(Boolean), visual: "none" as const };
  });
  const first: PlayerSlide = { title: a.title, points: a.subtitle ? [a.subtitle] : [], visual: "none" };
  return [first, ...sections].slice(0, 8);
}

// While the article is being written, the card's flow and key points make the slideshow; a card with neither gets none
// (a lone title slide would only repeat the heading).
function interimSlides(it: FeedCandidate): PlayerSlide[] {
  const out: PlayerSlide[] = [];
  if (Array.isArray(it.flow) && it.flow.length >= 2) it.flow.forEach((_, k) => out.push({ title: "How it works", points: [], visual: "flow", focus: k }));
  (Array.isArray(it.keyPoints) ? it.keyPoints : []).forEach((p, k) => out.push({ title: `Key point ${k + 1}`, points: [p], visual: "none" }));
  return out;
}
interface Resp { status: Status; error?: string; article?: DeepDive & { video?: unknown }; item?: FeedCandidate; video?: unknown }
const videoOf = (d: Resp | null) => readVideo(d?.video ?? d?.article?.video);

// Turn bare [n] citations (also runs like [1][3]) into links to #source-n; skips real links such as [n](url).
const linkCitations = (md: string) => md.replace(/\[(\d{1,3})\](?![(:])/g, "[$1](#source-$1)");

export default function ArticlePage() {
  const { itemId } = useParams<{ itemId: string }>();
  const goalId = useSearchParams().get("goal");
  const [data, setData] = useState<Resp | null>(null);
  const [problem, setProblem] = useState<"" | "missing" | "cap" | "network">("");
  const [slow, setSlow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requested = useRef(false);

  const request = useCallback(async () => {
    requested.current = true;
    const r = await fetch(`/api/items/${itemId}/deepdive`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    if (r.status === 429) { setProblem("cap"); return false; }
    if (r.status === 404) { setProblem("missing"); return false; }
    return true;
  }, [itemId]);

  const poll = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    try {
      const r = await fetch(`/api/items/${itemId}/deepdive`);
      if (r.status === 404) { setProblem("missing"); return; }
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as Resp;
      setData(d);
      setProblem("");
      if (d.status === "none" && !requested.current && !(await request())) return;
      if (d.status !== "ready" && d.status !== "failed") timer.current = setTimeout(poll, 2000);
      // Article done but its video still being made: check back every 5 s until it is ready or failed.
      else if (d.status === "ready" && videoBusy(videoOf(d)?.status ?? "none")) timer.current = setTimeout(poll, 5000);
    } catch {
      setProblem("network");
      timer.current = setTimeout(poll, 4000);
    }
  }, [itemId, request]);

  useEffect(() => {
    // Fetch the player chunk alongside the article data instead of after it (it is needed on every outcome but "missing").
    void import("@/components/slide-player");
    poll();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [poll]);

  const retry = async () => {
    setData((d) => (d ? { ...d, status: "queued", error: undefined } : d));
    if (await request()) poll();
  };

  const backHref = goalId ? `/goals/${goalId}/feed` : "/";
  const a = data?.status === "ready" ? data.article : undefined;
  const item = data?.item;
  const waiting = !a && problem !== "missing" && problem !== "cap" && data?.status !== "failed";
  // Without a running worker the article never arrives; after 90 s say so instead of spinning silently.
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), 90_000);
    return () => clearTimeout(t);
  }, [waiting]);
  const interim = item ? interimSlides(item) : [];
  const keyPoints = cleanAll(Array.isArray(item?.keyPoints) ? item.keyPoints : []);

  return (
    <article className="article">
      <QaThrow />
      <Link href={backHref} className="back-link"><ArrowLeft size={16} aria-hidden="true" /> {goalId ? "Back to feed" : "Home"}</Link>

      {problem === "missing" ? (
        <div className="error-box" role="alert"><title>Card not found · Primer</title><h1>Card not found</h1><p>It may have been removed from the library.</p></div>
      ) : a ? (
        <>
          <title>{`${a.title} · Primer`}</title>
          <header className="article-head">
            <h1 data-testid="article-title">{clean(a.title)}</h1>
            {a.subtitle && clean(a.subtitle).toLowerCase() !== clean(a.title).toLowerCase() && <p className="article-sub">{clean(a.subtitle)}</p>}
            <p className="byline">
              <span>Primer synthesis</span>
              <span>{a.sources.length} {a.sources.length === 1 ? "source" : "sources"}</span>
              {a.readMinutes > 0 && <span>{a.readMinutes} min read</span>}
            </p>
            <PageGuide page="article" />
          </header>

          <SlidePlayer slides={Array.isArray(a.slides) && a.slides.length ? a.slides : slidesFromArticle(a)} flow={a.flow ?? null}
            scene={a.scene ?? null} videoUrl={a.videoUrl ?? null} video={videoOf(data)} title={clean(a.title)} />
          {a.scene && Array.isArray(a.scene.elements) && a.scene.elements.length > 0 && !(Array.isArray(a.slides) && a.slides.some((x) => x.visual === "scene")) && <SceneRenderer scene={a.scene} />}

          <div className="prose" data-testid="article-body">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, children }) => {
                  const m = href?.match(/^#source-(\d+)$/);
                  if (m) return <sup className="cite-ref"><a href={href} aria-label={`Source ${m[1]}`}>{m[1]}</a></sup>;
                  return href?.startsWith("#")
                    ? <a href={href}>{children}</a>
                    : <a href={httpHref(href)} target="_blank" rel="noopener noreferrer">{children}</a>;
                },
                img: () => null,
              }}
            >
              {linkCitations(clean(a.markdown))}
            </Markdown>
          </div>

          {a.mermaid && <MermaidDiagram code={a.mermaid} label={`Diagram: ${a.title}`} />}

          {a.videos.length > 0 && (
            <section className="article-videos" aria-labelledby="vid-h">
              <h2 id="vid-h">Watch</h2>
              {a.videos.map((v) => (
                <figure key={v.youtubeId} className="video-169" tabIndex={0} aria-label={`Video: ${clean(v.title)}`}>
                  <iframe tabIndex={-1} src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtubeId)}?rel=0`} title={`Video: ${clean(v.title)}`}
                    width={640} height={360} loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin" />
                  <figcaption>{clean(v.title)}</figcaption>
                </figure>
              ))}
            </section>
          )}

          {a.sources.length > 0 && (
            <section className="sources" aria-labelledby="src-h" data-testid="article-sources">
              <h2 id="src-h">Sources</h2>
              <p className="muted">For more context, read the originals this was written from.</p>
              <ol>
                {[...a.sources].sort((x, y) => x.n - y.n).map((s) => (
                  <li key={s.n} id={`source-${s.n}`}>
                    <span className="src-n">{s.n}</span>
                    <a href={httpHref(s.url)} target="_blank" rel="noopener noreferrer">
                      <strong>{clean(s.title)}</strong>
                      <span className="meta">{s.source || sourceLabel({ source: "", url: s.url, type: "article" })} <ExternalLink size={12} aria-hidden="true" /></span>
                    </a>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <Link href={backHref} className="btn xl">{goalId ? "Back to feed" : "Home"}</Link>
        </>
      ) : (
        <div className="article-wait" aria-busy={data?.status !== "failed"}>
          <header className="article-head">
            <p className="eyebrow">{item ? sourceLabel(item) : "Go deeper"}</p>
            <title>{`${clean(item?.title) || "Preparing article"} · Primer`}</title>
            <h1>{clean(item?.title) || "Preparing your article"}</h1>
            {item?.about && <p className="article-sub">{clean(item.about)}</p>}
            <PageGuide page="article" />
          </header>
          {item && keyPoints.length > 0 && (
            <section className="prose" aria-labelledby="kp-h">
              <h2 id="kp-h" style={{ marginTop: 0 }}>Key points</h2>
              <ul>{keyPoints.map((p, k) => <li key={k}>{p}</li>)}</ul>
            </section>
          )}
          {item && !keyPoints.length && clean(item.summary) && clean(item.summary) !== clean(item.about) && <p>{clean(item.summary)}</p>}
          {item && data?.status !== "failed" && interim.length > 0 && (
            <SlidePlayer slides={interim} flow={cleanAll(Array.isArray(item.flow) ? item.flow : [])} scene={null}
              title={clean(item.title)} note="Preview from this card. The full slideshow arrives with the article." />
          )}
          {problem === "cap" ? (
            <div className="error-box" role="alert"><p>Today&apos;s limit for new deep dives is reached. Articles already written still open.</p></div>
          ) : data?.status === "failed" ? (
            <div className="error-box" role="alert">
              <p>The article could not be written{data.error ? `: ${data.error}` : "."}</p>
              <button className="btn" onClick={retry}><RotateCcw size={16} aria-hidden="true" /> Try again</button>
            </div>
          ) : (
            <>
              <p className="status-line" role="status">
                {!slow && <Loader2 size={18} className="spin" aria-hidden="true" />}
                {problem === "network" ? "Reconnecting…" : slow
                  ? "This is taking longer than usual. You can leave and come back — it keeps going in the background."
                  : "Writing a full article for this card… This usually takes about a minute."}
              </p>
              <div className="skeleton-lines" aria-hidden="true">
                {[92, 100, 86, 97, 64, 0, 95, 88, 100, 72].map((w, i) => <i key={i} style={{ width: `${w}%` }} />)}
              </div>
              {item && httpHref(item.url) && (
                <p className="muted">Meanwhile, the original is <a href={httpHref(item.url)} target="_blank" rel="noopener noreferrer">on {sourceLabel(item)}</a>.</p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}
