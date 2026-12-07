"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { clean } from "./text";

export type VideoStatus = "none" | "queued" | "writing" | "rendering" | "ready" | "failed";
export interface VideoInfo { status: VideoStatus; startedAt: string | null; queuedAt: string | null; etaSeconds: number | null; attempt: number; message: string }

const STATUSES: VideoStatus[] = ["none", "queued", "writing", "rendering", "ready", "failed"];
const STEPS: [VideoStatus, string][] = [["queued", "Queued"], ["writing", "Writing the animation"], ["rendering", "Rendering video"]];
export const videoBusy = (s: VideoStatus) => s === "queued" || s === "writing" || s === "rendering";

// The backend field may be missing, partial or a newer shape; anything unreadable counts as no video info.
export function readVideo(v: unknown): VideoInfo | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!STATUSES.includes(o.status as VideoStatus)) return null;
  const str = (x: unknown) => (typeof x === "string" && x ? x : null);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null);
  return {
    status: o.status as VideoStatus, startedAt: str(o.startedAt), queuedAt: str(o.queuedAt),
    etaSeconds: num(o.etaSeconds), attempt: num(o.attempt) ?? 1, message: str(o.message) ?? "",
  };
}

/** Share of the ring to fill: elapsed over the estimated total, capped at 95% until the video is actually ready. */
export function ringShare(elapsedS: number, totalS: number | null): number | null {
  if (!totalS) return null;
  return Math.min(0.95, Math.max(0, elapsedS / totalS));
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function VideoProgress({ video, reduced }: { video: VideoInfo; reduced: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const since = Date.parse(video.queuedAt ?? video.startedAt ?? "");
  const elapsed = Number.isFinite(since) ? Math.max(0, (now - since) / 1000) : null;
  // etaSeconds is the remaining estimate at the last poll: fix the total once per poll so the ring moves every second.
  const total = useRef<{ eta: number | null; total: number | null }>({ eta: null, total: null });
  if (total.current.eta !== video.etaSeconds) {
    total.current = { eta: video.etaSeconds, total: video.etaSeconds && elapsed !== null ? elapsed + video.etaSeconds : video.etaSeconds };
  }
  const share = ringShare(elapsed ?? 0, total.current.total);
  const left = share !== null && total.current.total && elapsed !== null ? Math.max(0, total.current.total - elapsed) : null;
  const cur = STEPS.findIndex(([s]) => s === video.status);
  const r = 42, c = 2 * Math.PI * r;
  const label = STEPS[cur]?.[1] ?? "Preparing";

  return (
    <div className="vgen" data-status={video.status}>
      <div className={share === null ? "vgen-ring is-indeterminate" : "vgen-ring"} role="progressbar" aria-label="Video progress"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={share === null ? undefined : Math.round(share * 100)} aria-valuetext={label}>
        <svg viewBox="0 0 100 100" aria-hidden="true" className={share === null && !reduced ? "spin" : undefined}>
          <circle cx="50" cy="50" r={r} className="ring-track" />
          <circle cx="50" cy="50" r={r} className="vgen-fill" strokeDasharray={c} strokeDashoffset={c * (1 - (share ?? 0.28))} />
        </svg>
        <span className="vgen-time" data-testid="watch-video-timer">{elapsed === null ? "--:--" : clock(elapsed)}</span>
      </div>
      <div className="vgen-text">
        <ol className="vgen-steps">
          {STEPS.map(([s, t], i) => {
            const state = i < cur ? "complete" : i === cur ? "current" : "pending";
            return (
              <li key={`${s}-${state}`} data-state={state} aria-current={state === "current" ? "step" : undefined}>
                <span className="vgen-dot" aria-hidden="true">{state === "complete" ? <Check size={11} strokeWidth={3} /> : null}</span>
                {t}<span className="sr-only">{state === "complete" ? " done" : state === "current" ? " in progress" : ""}</span>
              </li>
            );
          })}
        </ol>
        <p className="vgen-msg" aria-live="polite">{clean(video.message) || "Making a short animated video of this article."}</p>
        <p className="meta">
          {left !== null ? (left > 60 ? `About ${Math.round(left / 60)} min left` : left > 0 ? "Under a minute left" : "Taking a little longer than expected") : "Working out how long this takes"}
          {video.attempt > 1 ? ` · attempt ${video.attempt}` : ""}
        </p>
        <p className="muted">Keep watching the slides meanwhile.</p>
      </div>
    </div>
  );
}
