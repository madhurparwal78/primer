"use client";

import { useEffect, useState } from "react";
import { Timer, WifiOff } from "lucide-react";

/** Offline banner and the shared "Slow down" notice for 429s (raised by the fetch wrapper in account-menu). */
export function NetStatus() {
  const [offline, setOffline] = useState(false);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    const rate = (e: Event) => setWait(Math.min(600, Math.max(1, Number((e as CustomEvent).detail) || 30)));
    setOffline(!navigator.onLine);
    addEventListener("online", on);
    addEventListener("offline", off);
    addEventListener("primer:rate-limited", rate);
    return () => { removeEventListener("online", on); removeEventListener("offline", off); removeEventListener("primer:rate-limited", rate); };
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  if (!offline && wait <= 0) return null;
  return (
    <div className="net-status no-print" role="status" data-testid={offline ? "offline-banner" : "rate-banner"}>
      {offline ? (
        <><WifiOff size={18} aria-hidden="true" /> <span>You&apos;re offline. Cards you&apos;ve opened still work; new ones load when you reconnect.</span></>
      ) : (
        <><Timer size={18} aria-hidden="true" /> <span>Slow down: too many requests at once. You can try again in <b className="mono">{wait} s</b>.</span></>
      )}
    </div>
  );
}
