"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Maximize, Minimize, Pause, Play, Presentation, RotateCcw, Video } from "lucide-react";
import type { Scene } from "@/lib/types";
import { useReducedMotion } from "./use-reduced-motion";
import dynamic from "next/dynamic";

// KaTeX + the scene engine load only when a scene slide is shown.
const SceneRenderer = dynamic(() => import("./scene-renderer").then((m) => m.SceneRenderer), { ssr: false });
import { clean, cleanAll } from "./text";
import { VideoProgress, videoBusy, type VideoInfo, type VideoStatus } from "./video-status";

export interface PlayerSlide { title: string; points: string[]; visual: "none" | "flow" | "scene"; focus?: number }

// Drops list markers the writer left in ("1.", "- ") and points that are nothing but a marker or punctuation.
const pointsOf = (list: string[]) => cleanAll(list.map((p) => String(p ?? "").replace(/^\s*(?:\d+[.)]|[-*+•])(?:\s+|$)/, ""))).filter((p) => /[\p{L}\p{N}]/u.test(p));

// Reading-time based: ~60ms per character on top of a 3.5s base, kept between 4.5s and 13s.
const durationOf = (s: PlayerSlide, extra: string) =>
  Math.min(13_000, Math.max(4_500, 3_500 + 60 * (s.title.length + s.points.join(" ").length + extra.length)));

function FlowStage({ steps, focus }: { steps: string[]; focus: number }) {
  const current = useRef<HTMLLIElement>(null);
  // Long chains scroll inside the slide body; bring the current step into view without scrolling the page.
  useEffect(() => {
    const li = current.current, body = li?.closest(".slide-body");
    if (!li || !body) return;
    const b = body.getBoundingClientRect(), r = li.getBoundingClientRect();
    if (r.bottom > b.bottom) body.scrollTop += r.bottom - b.bottom;
    else if (r.top < b.top) body.scrollTop -= b.top - r.top;
  }, [focus]);
  return (
    <div className="flow-stage">
      <ol className="chain" aria-label={`Step ${focus + 1} of ${steps.length}`} style={{ "--n": steps.length } as React.CSSProperties}>
        {steps.map((s, i) => (
          <li key={i} ref={i === focus ? current : undefined} data-state={i < focus ? "done" : i === focus ? "current" : "next"} style={{ "--k": i } as React.CSSProperties}>
            <span className="chain-node" aria-hidden="true">{i < focus ? <Check strokeWidth={3} /> : i + 1}</span>
            <span className="chain-label">{s}</span>
          </li>
        ))}
      </ol>
      <p className="chain-focus"><span>Step {focus + 1}</span>{steps[focus]}</p>
    </div>
  );
}

// A lightweight title-card poster so the Video tab never shows a blank black box before playback.
function posterFor(title: string) {
  const esc = (t: string) => t.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" })[c] ?? c);
  const words = clean(title).split(/\s+/);
  const lines: string[] = [""];
  for (const w of words) {
    if ((lines[lines.length - 1] + " " + w).trim().length > 30 && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = (lines[lines.length - 1] + " " + w).trim();
  }
  if (lines[1] && lines[1].length > 32) lines[1] = lines[1].slice(0, 31) + "…";
  const text = lines.map((l, k) => `<text x="96" y="${360 + k * 76}" fill="#eef0f2" font-family="system-ui,sans-serif" font-size="62" font-weight="700">${esc(l)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#141518"/><rect x="96" y="250" width="64" height="8" rx="4" fill="#d4f53c"/>${text}<text x="96" y="${360 + lines.length * 76 + 20}" fill="#a0a6b0" font-family="system-ui,sans-serif" font-size="30">Press play to watch</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function SlidePlayer({ slides: raw, flow, scene, videoUrl, video, title, note }: {
  slides: PlayerSlide[]; flow: string[] | null; scene: Scene | null; videoUrl?: string | null; video?: VideoInfo | null; title: string; note?: string;
}) {
  const reduced = useReducedMotion();
  const steps = cleanAll(flow ?? []);
  const sceneSteps = scene && Array.isArray(scene.steps) ? scene.steps : [];
  const slides = raw
    .map((s) => ({ ...s, title: clean(s.title), points: pointsOf(Array.isArray(s.points) ? s.points : []).slice(0, 3) }))
    .map((s) => ({ ...s, visual: s.visual === "flow" && steps.length < 2 ? "none" as const : s.visual === "scene" && !sceneSteps.length ? "none" as const : s.visual }))
    .filter((s) => s.title || s.points.length);
  const n = slides.length;
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [token, setToken] = useState(0);
  // The slideshow is always the default; a video is offered in its own tab and never switched to automatically.
  // Older responses have only videoUrl (= ready); a "ready" status without a URL has nothing to play.
  const vstatus: VideoStatus = video ? (video.status === "ready" && !videoUrl ? "none" : video.status) : videoUrl ? "ready" : "none";
  const vbusy = videoBusy(vstatus);
  const hasVideoTab = vbusy || (vstatus === "ready" && !!videoUrl);
  const [tab, setTab] = useState<"slides" | "video">("slides");
  const [fresh, setFresh] = useState(false);
  const [toast, setToast] = useState(false);
  const [wasBusy, setWasBusy] = useState(vbusy);
  if (wasBusy !== vbusy) {
    setWasBusy(vbusy);
    if (!vbusy && vstatus === "ready") { setFresh(true); setToast(true); }
  }
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(false), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  // The first slide is shown at rest so it is readable the moment the player mounts; any later slide change animates.
  const [still, setStill] = useState(true);
  if (still && (i !== 0 || token !== 0)) setStill(false);
  const [fs, setFs] = useState<"off" | "native" | "pseudo">("off");
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const playBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (!reduced) setPlaying(true); }, [reduced]);
  useEffect(() => {
    const sync = () => setFs((f) => (document.fullscreenElement === root.current ? "native" : f === "native" ? "off" : f));
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  useEffect(() => { if (i >= n && n > 0) setI(n - 1); }, [i, n]);

  const go = useCallback((d: number) => setI((x) => Math.min(n - 1, Math.max(0, x + d))), [n]);
  const advance = () => { if (i < n - 1) setI(i + 1); else setPlaying(false); };
  const replay = () => { setI(0); setToken((t) => t + 1); setPlaying(!reduced); };
  const toggle = () => { if (!playing && i >= n - 1) { replay(); return; } setPlaying((p) => !p); };
  const fullscreen = async () => {
    if (fs !== "off") {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      setFs("off");
      return;
    }
    try { await root.current?.requestFullscreen(); setFs("native"); } catch { setFs("pseudo"); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("video, [role=tab]")) return;
    // Space toggles playback anywhere in the player; the Play button handles its own activation so it is not doubled.
    if (e.key === " " || e.key === "k") { if (t === playBtn.current) return; e.preventDefault(); toggle(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setPlaying(false); go(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setPlaying(false); go(-1); }
    else if (e.key === "f") { e.preventDefault(); fullscreen(); }
    else if (e.key === "Escape" && fs === "pseudo") setFs("off");
  };

  if (!n && !videoUrl && !vbusy) return null;
  const showVideo = tab === "video" && hasVideoTab;
  const s = slides[Math.min(i, n - 1)];
  const focus = Math.max(0, Math.min((s?.focus ?? 0), (s?.visual === "flow" ? steps.length : sceneSteps.length) - 1));
  const visualCaption = s?.visual === "flow" ? "" : s?.visual === "scene" ? clean(sceneSteps[focus]?.caption) : "";
  const dur = s ? durationOf(s, visualCaption) : 5000;

  return (
    <section className={`watch${fs !== "off" ? " is-fs" : ""}${fs === "pseudo" ? " is-pseudo-fs" : ""}`} aria-label={`Watch: ${title}`}
      data-testid="watch-player" ref={root} tabIndex={0} onKeyDown={onKey}>
      <div className="watch-head">
        <h2 className="watch-h">Watch</h2>
        {vstatus !== "none" && (
          <div className="watch-video" data-testid="watch-video-status" data-status={vstatus}>
            {hasVideoTab ? (
              <div className="seg" role="tablist" aria-label="Format">
                <button role="tab" aria-selected={!showVideo} onClick={() => setTab("slides")}><Presentation size={16} aria-hidden="true" /> Slides</button>
                <button role="tab" aria-selected={showVideo} data-testid="watch-video-tab" onClick={() => { setTab("video"); setPlaying(false); setFresh(false); setToast(false); }}>
                  <Video size={16} aria-hidden="true" /> Video
                  {vbusy && <span className="tab-note">In progress</span>}
                  {fresh && <span className="tab-badge" data-testid="watch-video-badge">New</span>}
                </button>
              </div>
            ) : vstatus === "failed" ? (
              <p className="meta">No video this time; the slideshow covers it.</p>
            ) : null}
          </div>
        )}
        {note && <span className="meta">{note}</span>}
      </div>
      {toast && <p className="toast" role="status" data-testid="watch-video-toast"><Check size={16} aria-hidden="true" /> Video ready. Open the Video tab when you like.</p>}

      {showVideo && vbusy && video ? (
        <div className="stage stage-gen"><VideoProgress video={video} reduced={reduced} /></div>
      ) : showVideo && videoUrl ? (
        <div className="stage stage-video">
          <video src={videoUrl} controls playsInline preload="metadata" data-testid="watch-video" width={1280} height={720} poster={posterFor(title)} />
        </div>
      ) : s ? (
        <>
          <div className="stage" data-playing={playing ? "true" : "false"}
            onTouchStart={(e) => { const p = e.touches[0]; touch.current = p ? { x: p.clientX, y: p.clientY } : null; }}
            onTouchEnd={(e) => {
              const t = touch.current; touch.current = null;
              const p = e.changedTouches[0];
              if (!t || !p) return;
              const dx = p.clientX - t.x, dy = p.clientY - t.y;
              if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) { setPlaying(false); go(dx < 0 ? 1 : -1); }
            }}>
            <div className="stage-progress" aria-hidden="true">
              {slides.map((_, k) => (
                <i key={k} className={k < i ? "done" : undefined}>
                  {k === i && (
                    <b key={`${i}-${token}`} className={reduced ? "static" : "run"} style={{ "--d": `${dur}ms` } as React.CSSProperties}
                      onAnimationEnd={() => { if (playing) advance(); }} />
                  )}
                </i>
              ))}
            </div>
            <div className={`slide slide-${s.visual}${i === 0 && s.visual === "none" ? " slide-cover" : ""}${still ? " is-still" : ""}`} key={`${i}-${token}`}>
              <p className="slide-num">{String(i + 1).padStart(2, "0")}<span>/ {String(n).padStart(2, "0")}</span></p>
              <h3 className="slide-title" data-testid="slide-title">{s.title}</h3>
              <div className="slide-body">
                {s.visual === "flow" && <FlowStage steps={steps} focus={focus} />}
                {s.visual === "scene" && scene && <div className="slide-scenebox"><SceneRenderer scene={scene} step={focus} compact /></div>}
                {s.points.length > 0 && (
                  <ul className="slide-points">
                    {s.points.map((p, k) => <li key={k} style={{ "--j": k } as React.CSSProperties}>{p}</li>)}
                  </ul>
                )}
              </div>
            </div>
          </div>

          <div className="watch-caption" aria-live="polite">
            {visualCaption && <p>{visualCaption}</p>}
            {s.visual !== "none" && s.points.length > 0 && <ul>{s.points.map((p, k) => <li key={k}>{p}</li>)}</ul>}
          </div>

          <div className="watch-controls">
            <button className="icon-btn" onClick={() => { setPlaying(false); go(-1); }} disabled={i === 0} aria-label="Previous slide"><ChevronLeft size={22} aria-hidden="true" /></button>
            <button ref={playBtn} className="icon-btn solid" data-testid="slide-play" onClick={toggle} aria-label={playing ? "Pause" : i >= n - 1 ? "Replay" : "Play"}>
              {playing ? <Pause size={20} aria-hidden="true" /> : i >= n - 1 ? <RotateCcw size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
            </button>
            <button className="icon-btn" data-testid="slide-next" onClick={() => { setPlaying(false); go(1); }} disabled={i >= n - 1} aria-label="Next slide"><ChevronRight size={22} aria-hidden="true" /></button>
            <button className="icon-btn replay-btn" onClick={replay} aria-label="Replay from the start"><RotateCcw size={18} aria-hidden="true" /></button>
            <button className="icon-btn" onClick={fullscreen} aria-label={fs !== "off" ? "Exit full screen" : "Full screen"} data-testid="slide-fullscreen">
              {fs !== "off" ? <Minimize size={18} aria-hidden="true" /> : <Maximize size={18} aria-hidden="true" />}
            </button>
          </div>
            <div className="slide-dots" role="group" aria-label="Slides">
              {slides.map((x, k) => (
                <button key={k} className={k === i ? "dot is-on" : k < i ? "dot is-done" : "dot"} aria-label={`Slide ${k + 1}: ${x.title}`}
                  aria-current={k === i ? "step" : undefined} onClick={() => { setPlaying(false); setI(k); }} />
              ))}
            </div>
        </>
      ) : null}
    </section>
  );
}
