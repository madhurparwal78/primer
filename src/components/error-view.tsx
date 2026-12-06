"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Compass, Lock, RotateCcw, Timer, WifiOff } from "lucide-react";

type Kind = "error" | "forbidden" | "rate" | "offline";
const ICON = { error: AlertTriangle, forbidden: Lock, rate: Timer, offline: WifiOff };

/** Shared failure state: what happened in one sentence, one way forward, a support code when there is one. */
export function ErrorView({ kind = "error", title, body, reset, digest, home = "/", homeLabel = "Go home", retryAfter }: {
  kind?: Kind; title: string; body: string; reset?: () => void; digest?: string; home?: string; homeLabel?: string; retryAfter?: number;
}) {
  const Icon = ICON[kind];
  const [left, setLeft] = useState(retryAfter ?? 0);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return (
    <div className="error-view" role="alert" data-testid={`error-${kind}`}>
      <span className="error-icon" data-kind={kind}><Icon size={24} aria-hidden="true" /></span>
      <h1>{title}</h1>
      <p className="muted">{body}</p>
      <div className="row">
        {reset && (
          <button type="button" className="btn primary lg" onClick={reset} disabled={left > 0} data-testid="error-retry">
            <RotateCcw size={18} aria-hidden="true" /> {left > 0 ? `Try again in ${left} s` : "Try again"}
          </button>
        )}
        <Link className="btn lg" href={home}><Compass size={18} aria-hidden="true" /> {homeLabel}</Link>
      </div>
      {digest && <p className="meta mono">Support code: {digest}</p>}
    </div>
  );
}

/** Route error boundary body (Next passes {error, reset}). */
export function RouteError({ error, reset, title, body, home, homeLabel }: {
  error: Error & { digest?: string }; reset: () => void; title: string; body: string; home?: string; homeLabel?: string;
}) {
  useEffect(() => { console.error("[route error]", error); }, [error]);
  return <ErrorView title={title} body={body} reset={reset} digest={error.digest} home={home} homeLabel={homeLabel} />;
}

function QaThrowImpl({ at = "page" }: { at?: "page" | "root" }) {
  const [hit, setHit] = useState(false);
  useEffect(() => { if (new URLSearchParams(location.search).get("qa-throw") === at) setHit(true); }, [at]);
  if (hit) throw new Error("QA: simulated render error");
  return null;
}
// ponytail: QA-only error trigger (?qa-throw); NEXT_PUBLIC_QA_ERRORS is inlined at build, so production builds drop it.
export const QaThrow = process.env.NEXT_PUBLIC_QA_ERRORS === "1" ? QaThrowImpl : (_: { at?: "page" | "root" }) => null;
