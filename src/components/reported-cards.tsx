"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Flag } from "lucide-react";
import { friendlyError, plural } from "./format";
import { clean } from "./text";
import { httpHref } from "@/lib/safe-url";

type Open = { itemId: string; title: string; url: string; reports: number; reasons: Record<string, number>; notes: string[]; goals: { id: string; title: string }[]; firstReportedAt: string };
type Hidden = { itemId: string; title: string; url: string; hiddenAt: string };
type Action = "remove" | "hide" | "dismiss" | "unhide";
const REASON: Record<string, string> = {
  wrong: "Wrong or misleading", broken_link: "Broken link", off_topic: "Off-topic", thin: "Too thin", other: "Other",
};
const DONE: Record<Action, string> = { remove: "Removed from its goals.", hide: "Hidden everywhere.", dismiss: "Report dismissed.", unhide: "Card is visible again." };

/** Owner only: cards people reported, and what to do with them. */
export function ReportedCards() {
  const [data, setData] = useState<{ open: Open[]; hidden: Hidden[] } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    setLoadError(false);
    fetch("/api/admin/reports")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { open?: Open[]; hidden?: Hidden[] }) => setData({ open: d.open ?? [], hidden: d.hidden ?? [] }))
      .catch(() => setLoadError(true));
  }, []);
  useEffect(load, [load]);

  async function act(itemId: string, action: Action) {
    setBusy(itemId);
    setMsg(null);
    try {
      const r = await fetch(`/api/admin/reports/${itemId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
      const d = (await r.json().catch(() => ({}))) as { error?: unknown };
      if (!r.ok) throw new Error(friendlyError(d.error, ""));
      setMsg({ ok: true, text: DONE[action] });
      load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message || "That did not go through. Try again." });
    }
    setBusy(null);
  }

  const source = (title: string, url: string) => {
    const href = httpHref(url);
    const label = clean(title) || url;
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="reported-title">
        {label} <ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
      </a>
    ) : <strong className="reported-title">{label}</strong>;
  };

  return (
    <section className="panel" aria-labelledby="reports-h" data-testid="reports-panel">
      <h2 id="reports-h"><Flag size={18} aria-hidden="true" /> Reported cards</h2>
      {loadError ? (
        <div className="error-box" role="alert">
          <p>Could not load reports.</p>
          <button className="btn" onClick={load}>Retry</button>
        </div>
      ) : !data ? (
        <div className="skeleton list-skel" aria-busy="true" />
      ) : (
        <>
          {data.open.length === 0 ? <p className="muted" data-testid="reports-empty">No reported cards.</p> : (
            <ul className="reported-list">
              {data.open.map((o) => (
                <li key={o.itemId} className="reported" data-testid="reported-card">
                  {source(o.title, o.url)}
                  <p className="meta">
                    {plural(o.reports, "report")}: {Object.entries(o.reasons).map(([k, n]) => `${REASON[k] ?? k} ×${n}`).join(", ")}
                  </p>
                  {o.goals.length > 0 && <p className="muted">In {o.goals.map((g) => clean(g.title)).join(", ")}</p>}
                  {o.notes.length > 0 && <ul className="reported-notes">{o.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
                  <div className="row">
                    <button className="btn" disabled={busy === o.itemId} onClick={() => act(o.itemId, "remove")}>Remove from {o.goals.length === 1 ? "goal" : "goals"}</button>
                    <button className="btn danger" disabled={busy === o.itemId} onClick={() => act(o.itemId, "hide")}>Hide everywhere</button>
                    <button className="btn" disabled={busy === o.itemId} onClick={() => act(o.itemId, "dismiss")}>Dismiss</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.hidden.length > 0 && (
            <>
              <h3 className="reported-sub">Hidden cards</h3>
              <ul className="reported-list">
                {data.hidden.map((h) => (
                  <li key={h.itemId} className="reported" data-testid="hidden-card">
                    {source(h.title, h.url)}
                    <div className="row">
                      <button className="btn" disabled={busy === h.itemId} onClick={() => act(h.itemId, "unhide")}>Unhide</button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <p className={msg?.ok === false ? "error" : "notice"} role="status" hidden={!msg}>{msg?.text}</p>
    </section>
  );
}
