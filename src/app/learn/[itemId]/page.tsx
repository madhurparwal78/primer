"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import type { DeepDive, FeedCandidate } from "@/lib/types";
import { MermaidDiagram } from "@/components/mermaid-diagram";
import { SceneRenderer } from "@/components/scene-renderer";
import { sourceLabel } from "@/components/source-label";

type Status = "none" | "queued" | "running" | "ready" | "failed";
interface Resp { status: Status; error?: string; article?: DeepDive; item?: FeedCandidate }

// Turn bare [n] citations (also runs like [1][3]) into links to #source-n; skips real links such as [n](url).
const linkCitations = (md: string) => md.replace(/\[(\d{1,3})\](?![(:])/g, "[$1](#source-$1)");

export default function ArticlePage() {
  const { itemId } = useParams<{ itemId: string }>();
  const goalId = useSearchParams().get("goal");
  const [data, setData] = useState<Resp | null>(null);
  const [problem, setProblem] = useState<"" | "missing" | "cap" | "network">("");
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
    } catch {
      setProblem("network");
      timer.current = setTimeout(poll, 4000);
    }
  }, [itemId, request]);

  useEffect(() => {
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

  return (
    <article className="article">
      <Link href={backHref} className="back-link"><ArrowLeft size={16} aria-hidden="true" /> {goalId ? "Back to feed" : "Home"}</Link>

      {problem === "missing" ? (
        <div className="error-box" role="alert"><h1>Card not found</h1><p>It may have been removed from the library.</p></div>
      ) : a ? (
        <>
          <title>{`${a.title} · Primer`}</title>
          <header className="article-head">
            <h1 data-testid="article-title">{a.title}</h1>
            {a.subtitle && <p className="article-sub">{a.subtitle}</p>}
            <p className="byline">
              <span>Primer synthesis</span>
              <span>{a.sources.length} {a.sources.length === 1 ? "source" : "sources"}</span>
              {a.readMinutes > 0 && <span>{a.readMinutes} min read</span>}
            </p>
          </header>

          {a.scene && Array.isArray(a.scene.elements) && a.scene.elements.length > 0 && <SceneRenderer scene={a.scene} />}

          <div className="prose" data-testid="article-body">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, children }) => {
                  const m = href?.match(/^#source-(\d+)$/);
                  if (m) return <sup className="cite-ref"><a href={href} aria-label={`Source ${m[1]}`}>{m[1]}</a></sup>;
                  return href?.startsWith("#")
                    ? <a href={href}>{children}</a>
                    : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
                },
                img: () => null,
              }}
            >
              {linkCitations(a.markdown)}
            </Markdown>
          </div>

          {a.mermaid && <MermaidDiagram code={a.mermaid} label={`Diagram: ${a.title}`} />}

          {a.videos.length > 0 && (
            <section className="article-videos" aria-labelledby="vid-h">
              <h2 id="vid-h">Watch</h2>
              {a.videos.map((v) => (
                <figure key={v.youtubeId} className="video-169">
                  <iframe src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtubeId)}?rel=0`} title={v.title}
                    width={640} height={360} loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin" />
                  <figcaption>{v.title}</figcaption>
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
                    <a href={s.url} target="_blank" rel="noopener noreferrer">
                      <strong>{s.title}</strong>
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
            <h1>{item?.title ?? "Preparing your article"}</h1>
            {item?.about && <p className="article-sub">{item.about}</p>}
          </header>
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
                <Loader2 size={18} className="spin" aria-hidden="true" />
                {problem === "network" ? "Reconnecting…" : data?.status === "running" ? "Reading the sources and writing your article" : "Starting the writer"}
              </p>
              <div className="skeleton-lines" aria-hidden="true">
                {[92, 100, 86, 97, 64, 0, 95, 88, 100, 72].map((w, i) => <i key={i} style={{ width: `${w}%` }} />)}
              </div>
              {item?.url && (
                <p className="muted">Meanwhile, the original is <a href={item.url} target="_blank" rel="noopener noreferrer">on {sourceLabel(item)}</a>.</p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}
