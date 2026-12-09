"use client";

// One application in detail: status timeline, interview time, follow-up, notes. A native <dialog> gives focus
// trapping and Escape for free; on phones it is a bottom sheet, on desktop a right-hand panel.
import { useEffect, useRef, useState } from "react";
import { CalendarClock, Check, MessagesSquare, X } from "lucide-react";
import Link from "next/link";
import type { JobApplication } from "@/lib/types";
import { STATUSES } from "@/components/careers";
import { when } from "@/components/dashboard";
import { BriefPanel } from "@/components/brief-panel";
import { mockHref } from "@/components/mock-interview";

type Ev = { kind: string; fromStatus: string; toStatus: string; note: string; at: string };
const s = (x: unknown) => (typeof x === "string" ? x : "");
const label = (st: string) => STATUSES.find((x) => x.value === st)?.label ?? st;
const pad = (n: number) => String(n).padStart(2, "0");
/** ISO -> value for <input type="datetime-local"> in the user's time zone. */
const toLocal = (iso: string | null | undefined) => {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const followUpDue = (a: JobApplication) => !!a.followUpAt && Date.parse(a.followUpAt) <= Date.now();

function text(e: Ev) {
  switch (e.kind) {
    case "created": return `Added${e.toStatus ? ` as ${label(e.toStatus)}` : ""}`;
    case "status": return e.fromStatus ? `${label(e.fromStatus)} to ${label(e.toStatus)}` : `Moved to ${label(e.toStatus)}`;
    case "interview_scheduled": return "Interview scheduled";
    case "prepared": return "Application prepared";
    case "note": return "Note";
    default: return e.kind.replace(/_/g, " ");
  }
}

export function ApplicationDrawer({ a, onClose, onPatch }: { a: JobApplication; onClose: () => void; onPatch: (b: Partial<JobApplication>) => Promise<boolean> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [at, setAt] = useState(toLocal(a.interviewAt));
  const [notes, setNotes] = useState(a.notes);
  const [saved, setSaved] = useState("");
  const [rev, setRev] = useState(0);

  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    fetch(`/api/applications/${a.id}/events`).then((r) => (r.ok ? r.json() : null))
      .then((d: { events?: unknown } | null) => setEvents((Array.isArray(d?.events) ? d.events : []).map((x) => {
        const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
        return { kind: s(o.kind), fromStatus: s(o.fromStatus), toStatus: s(o.toStatus), note: s(o.note), at: s(o.at) };
      }).filter((e) => e.kind && e.at).sort((x, y) => y.at.localeCompare(x.at))))
      .catch(() => setEvents([]));
  }, [a.id, rev]);

  const save = async (b: Partial<JobApplication>, done: string) => {
    setSaved("");
    if (await onPatch(b)) { setSaved(done); setRev((r) => r + 1); }
  };
  const due = followUpDue(a);
  const followedUp = () => {
    const n = [notes.trim(), `Followed up ${when(new Date().toISOString())}.`].filter(Boolean).join("\n");
    setNotes(n);
    return save({ followUpAt: null, notes: n }, "Marked as followed up.");
  };

  return (
    <dialog ref={ref} className="drawer" aria-labelledby="drawer-h" data-testid="app-drawer" onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="drawer-body">
        <div className="drawer-head">
          <div>
            <h2 id="drawer-h">{a.role || "Role"}</h2>
            <p className="meta">{a.company} · {label(a.status)}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}><X size={20} aria-hidden="true" /></button>
        </div>

        {(a.followUpAt || due) && (
          <div className="drawer-follow" data-due={due || undefined}>
            <p>{due ? <strong className="badge-due">Follow-up due</strong> : "Follow up"} {when(a.followUpAt ?? "")}{a.appliedAt ? ` · applied ${when(a.appliedAt)}` : ""}</p>
            <button type="button" className="btn" data-testid="mark-followed-up"
              onClick={followedUp}>
              <Check size={16} aria-hidden="true" /> Mark followed up
            </button>
          </div>
        )}

        <form className="drawer-sec" onSubmit={(e) => {
          e.preventDefault();
          // A scheduled interview means the application is interviewing; never move it backwards from offer/closed.
          const bump = at && (a.status === "saved" || a.status === "applied") ? { status: "interviewing" as const } : {};
          save({ interviewAt: at ? new Date(at).toISOString() : null, ...bump }, at ? `Interview time saved${"status" in bump ? ". Status is now Interviewing." : "."}` : "Interview time cleared.");
        }}>
          <label className="field"><span><CalendarClock size={16} aria-hidden="true" /> Interview date and time</span>
            <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} data-testid="interview-at" />
          </label>
          <div className="row">
            <button type="submit" className="btn primary" data-testid="interview-save">Save time</button>
            {a.interviewAt && <button type="button" className="btn ghost" onClick={() => { setAt(""); save({ interviewAt: null }, "Interview time cleared."); }}>Clear</button>}
          </div>
        </form>

        <form className="drawer-sec" onSubmit={(e) => { e.preventDefault(); save({ notes: notes.trim() }, "Notes saved."); }}>
          <label className="field"><span>Notes</span>
            <textarea rows={4} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Recruiter name, salary range, what they asked…" data-testid="app-notes" />
          </label>
          <button type="submit" className="btn" disabled={notes.trim() === a.notes.trim()}>Save notes</button>
        </form>
        <p className="meta" role="status">{saved}</p>

        <BriefPanel appId={a.id} company={a.company} />
        <Link className="btn ghost brief-mock" href={mockHref({ applicationId: a.id, goalId: a.goalId })}><MessagesSquare size={16} aria-hidden="true" /> Mock interview for this role</Link>

        <section className="drawer-sec" aria-labelledby="tl-h">
          <h3 id="tl-h" className="section-title">Timeline</h3>
          {events === null ? <div className="skeleton list-skel" aria-busy="true" />
            : events.length === 0 ? <p className="muted">No history yet. Status changes show up here.</p>
            : (
              <ol className="app-tl" data-testid="app-timeline">
                {events.map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span className="app-tl-dot" aria-hidden="true" />
                    <div><strong>{text(e)}</strong>{e.note && <p>{e.kind === "interview_scheduled" && when(e.note, true) ? when(e.note, true) : e.note}</p>}<span className="meta">{when(e.at, true)}</span></div>
                  </li>
                ))}
              </ol>
            )}
        </section>
      </div>
    </dialog>
  );
}
