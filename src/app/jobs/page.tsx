"use client";

import { QaThrow } from "@/components/error-view";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, ExternalLink, FileText, PanelRight, Loader2, MessagesSquare, Pencil, Plus, Search, Send, Trash2, X } from "lucide-react";
import type { ApplicationStatus, JobApplication } from "@/lib/types";
import { STATUSES, readApplication, send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { Matches, SearchSetup, startSearch } from "@/components/job-search";
import { ApplyAssistant } from "@/components/apply-assistant";
import { ApplicationDrawer, followUpDue } from "@/components/application-drawer";
import { when } from "@/components/dashboard";
import { useProfile } from "@/components/career-profile";
import { httpHref } from "@/lib/safe-url";
import { PageGuide } from "@/components/page-guide";

type View = "search" | "matches" | "tracker";
const VIEWS: { value: View; label: string }[] = [{ value: "search", label: "Search" }, { value: "matches", label: "Matches" }, { value: "tracker", label: "Tracker" }];
type Draft = { company: string; role: string; url: string; notes: string; status: ApplicationStatus };
const EMPTY: Draft = { company: "", role: "", url: "", notes: "", status: "saved" };
type Filter = ApplicationStatus | "active" | "all";
const ACTIVE: ApplicationStatus[] = ["saved", "applied", "interviewing"];
const FILTERS: { value: Filter; label: string }[] = [{ value: "active", label: "Active" }, ...STATUSES, { value: "all", label: "All" }];
const shows = (f: Filter, s: ApplicationStatus) => f === "all" || f === s || (f === "active" && ACTIVE.includes(s));

export default function JobsPage() {
  const [apps, setApps] = useState<JobApplication[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; d: Draft } | null>(null);
  const [tab, setTab] = useState<Filter>("active");
  const [msg, setMsg] = useState("");
  const [goalRole, setGoalRole] = useState("");
  const [profile] = useProfile();
  const profileRole = profile?.roleTitle.trim() ?? "";
  const [view, setView] = useState<View>("search");
  const [searchId, setSearchId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [matchQs, setMatchQs] = useState(""); // Matches' filter params, kept while on other tabs so coming back restores them
  const showMatches = (id: string, n = "") => { setSearchId(id); setNotice(n); go("matches"); };
  const [applyFor, setApplyFor] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const openDetail = (id: string | null) => { setDetail(id); history.replaceState(null, "", id ? `/jobs?tab=tracker&app=${id}` : "/jobs?tab=tracker"); };
  const prepareFor = (id: string) => {
    setApplyFor(id);
    requestAnimationFrame(() => document.getElementById("apply-panel")?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  };
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const v = p.get("tab");
    // Older ?app= links (dashboard follow-ups) open the tracker drawer.
    if (VIEWS.some((x) => x.value === v)) setView(v as View);
    else if (p.get("app")) setView("tracker");
    setDetail(p.get("app"));
    if (v === "matches") {
      setSearchId(p.get("search"));
      for (const k of ["tab", "search", "app"]) p.delete(k);
      setMatchQs(p.toString()); // Matches validates these
    }
  }, []);
  // Matches' URL carries the search and its filters (replaceState: reload and shared links keep them; Back is not promised).
  // Other tabs drop them; go() writes those.
  useEffect(() => {
    if (view !== "matches") return;
    const p = new URLSearchParams({ tab: "matches", ...(searchId && { search: searchId }) });
    for (const [k, v] of new URLSearchParams(matchQs)) p.append(k, v);
    history.replaceState(null, "", `/jobs?${p}`);
  }, [view, searchId, matchQs]);
  const go = (v: View) => { setView(v); if (v !== "matches") history.replaceState(null, "", v === "search" ? "/jobs" : `/jobs?tab=${v}`); };

  const load = useCallback(() => {
    fetch("/api/applications").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: { applications?: unknown }) => {
        setApps((Array.isArray(d.applications) ? d.applications : []).map(readApplication).filter((a): a is JobApplication => !!a));
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);
  // Fallback prefill for Search: the newest job goal's title.
  useEffect(() => {
    fetch("/api/goals").then((r) => (r.ok ? r.json() : null))
      .then((d: { goals?: { title?: string; isJob?: boolean }[] } | null) => setGoalRole(d?.goals?.find((g) => g.isJob)?.title ?? "")).catch(() => {});
  }, []);

  const patch = async (id: string, body: Partial<JobApplication>) => {
    const prev = apps;
    setApps((xs) => xs?.map((a) => (a.id === id ? { ...a, ...body } : a)) ?? xs);
    const { ok, data } = await send(`/api/applications/${id}`, "PATCH", body);
    if (!ok) { setApps(prev); setMsg(friendlyError(data.error, "Could not save that change.")); }
    return ok;
  };
  const remove = async (id: string) => {
    const { ok, data } = await send(`/api/applications/${id}`, "DELETE");
    if (ok) setApps((xs) => xs?.filter((a) => a.id !== id) ?? xs);
    else setMsg(friendlyError(data.error, "Could not delete that job."));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const d = editing.d;
    const body = { company: d.company.trim(), role: d.role.trim(), url: d.url.trim() || null, notes: d.notes.trim(), status: d.status };
    setMsg("");
    if (editing.id) {
      if (await patch(editing.id, body)) setEditing(null);
      return;
    }
    const { ok, data } = await send<{ application?: unknown; id?: string }>("/api/applications", "POST", body);
    if (!ok) { setMsg(friendlyError(data.error, "Could not add that job.")); return; }
    setEditing(null);
    if (!shows(tab, d.status)) setTab(d.status);
    load();
  }

  // Runs the in-app search for a card's role (no location: applications don't have one), then shows its matches.
  const findFor = async (role: string) => {
    const r = await startSearch(role);
    if ("error" in r) return r.error;
    showMatches(r.id);
    return "";
  };
  const applyApp = apps?.find((a) => a.id === applyFor);
  const detailApp = view === "tracker" ? apps?.find((a) => a.id === detail) : undefined;
  const by = (s: ApplicationStatus) => (apps ?? []).filter((a) => a.status === s);
  const count = (f: Filter) => (apps ?? []).filter((a) => shows(f, a.status)).length;

  return (
    <div className="jobs-page">
      <QaThrow />
      <title>Jobs · Primer</title>
      <div className="jobs-head">
        <div>
          <h1 className="page-title">Jobs</h1>
          <p className="lede">Search many job boards, see how well each posting fits, and get each application ready. You submit it yourself on the employer&apos;s site.</p>
          <PageGuide page="jobs" />
        </div>
        {view === "tracker" && <button type="button" className="btn primary" data-testid="jobs-add" onClick={() => setEditing({ id: null, d: { ...EMPTY, status: tab === "active" || tab === "all" ? "saved" : tab } })}>
          <Plus size={18} aria-hidden="true" /> Add a job
        </button>}
      </div>
      <div className="jobs-views" role="group" aria-label="Jobs view">
        {VIEWS.map((v) => <button key={v.value} type="button" aria-pressed={view === v.value} data-testid={`jobs-view-${v.value}`} onClick={() => { setNotice(""); go(v.value); }}>{v.label}</button>)}
      </div>
      {view === "search" && <SearchSetup key={profileRole || goalRole} initialQuery={profileRole || goalRole} onRan={showMatches} onOpen={(id) => showMatches(id)} />}
      {view === "matches" && <Matches searchId={searchId} notice={notice} fallbackRole={profileRole || goalRole} initialQuery={matchQs} onQuery={setMatchQs} onPick={(id) => { setSearchId(id); setNotice(""); }} onSaved={load} />}
      {view === "tracker" && <>
      {msg && <p className="error" role="alert">{msg}</p>}

      {editing && (
        <form className="panel job-form" onSubmit={submit} aria-label={editing.id ? "Edit job" : "Add a job"} data-testid="job-form">
          <div className="grid-2">
            <label className="field"><span>Company</span>
              <input required maxLength={120} value={editing.d.company} data-testid="job-company" autoFocus
                onChange={(e) => setEditing({ ...editing, d: { ...editing.d, company: e.target.value } })} />
            </label>
            <label className="field"><span>Role</span>
              <input required maxLength={160} value={editing.d.role} data-testid="job-role"
                onChange={(e) => setEditing({ ...editing, d: { ...editing.d, role: e.target.value } })} />
            </label>
          </div>
          <div className="grid-2">
            <label className="field"><span>Posting link <span className="muted">(optional)</span></span>
              <input type="url" placeholder="https://" maxLength={2000} value={editing.d.url} data-testid="job-url"
                onChange={(e) => setEditing({ ...editing, d: { ...editing.d, url: e.target.value } })} />
            </label>
            <label className="field"><span>Status</span>
              <select value={editing.d.status} onChange={(e) => setEditing({ ...editing, d: { ...editing.d, status: e.target.value as ApplicationStatus } })}>
                {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
          </div>
          <label className="field"><span>Notes <span className="muted">(optional)</span></span>
            <textarea rows={3} maxLength={5000} value={editing.d.notes} placeholder="Recruiter name, dates, salary range…"
              onChange={(e) => setEditing({ ...editing, d: { ...editing.d, notes: e.target.value } })} />
          </label>
          <div className="row">
            <button type="submit" className="btn primary" data-testid="job-save">{editing.id ? "Save changes" : "Add job"}</button>
            <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {failed && !apps ? (
        <div className="error-box" role="alert"><p>Could not load your jobs.</p><button className="btn" onClick={load}>Retry</button></div>
      ) : apps === null ? (
        <div className="skeleton list-skel" aria-busy="true" />
      ) : (
        <>
          <div className="status-tabs" role="group" aria-label="Show status">
            {FILTERS.map((s) => (
              <button key={s.value} type="button" aria-pressed={tab === s.value} data-testid={`jobs-filter-${s.value}`} onClick={() => setTab(s.value)}>
                {s.label} <span className="meta">{count(s.value)}</span>
              </button>
            ))}
          </div>
          {apps.length === 0 && !editing && <p className="muted jobs-empty">No jobs yet. Add the first one you are considering; you can move it along as it progresses.</p>}
          {applyApp && (
            <section id="apply-panel" className="panel apply-panel" aria-labelledby="apply-h" data-testid="apply-panel">
              <div className="apply-head">
                <h2 id="apply-h">Prepare: {applyApp.role} at {applyApp.company}</h2>
                <button type="button" className="icon-btn" aria-label="Close" onClick={() => setApplyFor(null)}><X size={18} aria-hidden="true" /></button>
              </div>
              <ApplyAssistant key={applyApp.id} appId={applyApp.id} autoStart onApplied={() => { setMsg(""); load(); }} />
            </section>
          )}
          {apps.length > 0 && count(tab) === 0 && <p className="muted jobs-empty">Nothing here. Pick another filter to see the rest.</p>}
          <div className="board" data-multi={tab === "active" || tab === "all" || undefined}>
            {STATUSES.map((s) => (
              <section key={s.value} className="board-col" data-active={shows(tab, s.value) || undefined} data-empty={!by(s.value).length || undefined} aria-labelledby={`col-${s.value}`}>
                <h2 id={`col-${s.value}`} className="board-col-h">{s.label} <span className="meta">{by(s.value).length}</span></h2>
                <ul>
                  {by(s.value).map((a) => (
                    <JobCard key={a.id} a={a} onDetail={() => openDetail(a.id)} preparing={applyFor === a.id} onPrepare={() => prepareFor(a.id)} onFind={() => findFor(a.role)} onPatch={(b) => patch(a.id, b)} onDelete={() => remove(a.id)}
                      onEdit={() => setEditing({ id: a.id, d: { company: a.company, role: a.role, url: a.url ?? "", notes: a.notes, status: a.status } })} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
      {detailApp && <ApplicationDrawer key={detailApp.id} a={detailApp} onClose={() => openDetail(null)} onPatch={(b) => patch(detailApp.id, b)} />}
      </>}
    </div>
  );
}

function JobCard({ a, onDetail, preparing, onPrepare, onFind, onPatch, onEdit, onDelete }: { a: JobApplication; onDetail: () => void; preparing: boolean; onPrepare: () => void; onFind: () => Promise<string>; onPatch: (b: Partial<JobApplication>) => Promise<boolean>; onEdit: () => void; onDelete: () => void }) {
  const [prep, setPrep] = useState(false);
  const [jd, setJd] = useState("");
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 5000); return () => clearTimeout(t); }, [confirm]);

  async function find() {
    setFinding(true);
    setErr("");
    const e = await onFind();
    setFinding(false);
    setErr(e);
  }

  async function startPrep(e: React.FormEvent) {
    e.preventDefault();
    if (jd.trim().length < 50) { setErr("Paste at least 50 characters of the job description."); return; }
    setBusy(true);
    setErr("");
    const { ok, status, data } = await send<{ goalId?: string }>("/api/interview-prep", "POST", { jobText: jd.trim(), resume: "saved" });
    setBusy(false);
    if (!ok || !data.goalId) { setErr(friendlyError(data.error, status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start prep.")); return; }
    await onPatch({ goalId: data.goalId });
    setPrep(false);
  }

  return (
    <li className="job-card" data-testid="job-card" data-status={a.status}>
      <div className="job-card-top">
        <div className="job-card-title">
          <strong>{a.role || "Role"}</strong>
          <span>{a.company}</span>
        </div>
        <button type="button" className="icon-btn" aria-label={`Edit ${a.role} at ${a.company}`} onClick={onEdit}><Pencil size={18} aria-hidden="true" /></button>
        <button type="button" className={confirm ? "btn danger" : "icon-btn danger"} data-testid="job-delete" aria-label={confirm ? "Confirm delete" : `Delete ${a.role} at ${a.company}`}
          onClick={() => (confirm ? onDelete() : setConfirm(true))}>
          {confirm ? "Delete" : <Trash2 size={18} aria-hidden="true" />}
        </button>
      </div>
      {(followUpDue(a) || a.interviewAt) && (
        <p className="job-badges">
          {followUpDue(a) && <span className="badge-due" data-testid="followup-due">Follow-up due</span>}
          {a.interviewAt && <span className="pill"><CalendarClock size={14} aria-hidden="true" /> {when(a.interviewAt, true)}</span>}
        </p>
      )}
      {httpHref(a.url) && <a className="job-link" href={httpHref(a.url)} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" /> Posting</a>}
      {a.notes && <p className="job-notes">{a.notes}</p>}
      <label className="field job-status-field"><span className="sr-only">Status</span>
        <select value={a.status} data-testid="job-status" aria-label={`Status of ${a.role} at ${a.company}`} onChange={(e) => onPatch({ status: e.target.value as ApplicationStatus })}>
          {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      <div className="job-actions">
        <button type="button" className="btn ghost" data-testid="app-details" onClick={onDetail}><PanelRight size={16} aria-hidden="true" /> Details and timeline</button>
        {a.goalId ? (
          <Link className="btn ghost" href={`/goals/${a.goalId}/questions`}><MessagesSquare size={16} aria-hidden="true" /> Prep questions</Link>
        ) : (
          <button type="button" className="btn ghost" aria-expanded={prep} onClick={() => setPrep((p) => !p)}><MessagesSquare size={16} aria-hidden="true" /> Interview prep</button>
        )}
        {a.resumeVersionId ? (
          <Link className="btn ghost" href={`/resume?version=${a.resumeVersionId}`}><FileText size={16} aria-hidden="true" /> Tailored resume</Link>
        ) : (
          <Link className="btn ghost" href={`/resume?app=${a.id}${a.goalId ? `&goal=${a.goalId}` : ""}`}><FileText size={16} aria-hidden="true" /> Tailor resume</Link>
        )}
        {a.status === "saved" && <button type="button" className="btn ghost" aria-expanded={preparing} aria-controls="apply-panel" data-testid="apply-prepare" onClick={onPrepare}><Send size={16} aria-hidden="true" /> Prepare application</button>}
        <button type="button" className="btn ghost" data-testid="job-find-openings" disabled={finding} onClick={find}>
          {finding ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Starting search…</> : <><Search size={16} aria-hidden="true" /> Find openings</>}
        </button>
      </div>
      {prep && (
        <form className="job-prep" onSubmit={startPrep}>
          <label className="field"><span>Job description</span>
            <textarea rows={5} value={jd} onChange={(e) => setJd(e.target.value)} maxLength={20000} placeholder="Paste the posting. Your saved resume is used for questions about your past." />
          </label>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Starting…</> : "Start interview prep"}</button>
        </form>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </li>
  );
}
