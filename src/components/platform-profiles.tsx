"use client";

// LinkedIn / Naukri / Indeed profiles: bring the profile in, check it, and get rewrites to copy over by hand.
// /api/platform-profiles/** is owned by the backend module, so every response is coerced before rendering.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, CircleDashed, ClipboardPaste, Copy, FileUp, Loader2, PenLine, Plus, RefreshCw, Sparkles, TriangleAlert, X } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { clean } from "@/components/text";
import { ProgressRing } from "@/components/progress-ring";
import { useProfile } from "@/components/career-profile";

export type Platform = "linkedin" | "indeed" | "naukri";
export const PLATFORMS: { value: Platform; label: string }[] = [
  { value: "linkedin", label: "LinkedIn" },
  { value: "naukri", label: "Naukri" },
  { value: "indeed", label: "Indeed" },
];
export const platformLabel = (p: Platform) => PLATFORMS.find((x) => x.value === p)?.label ?? p;
/** Naukri first for India, LinkedIn first everywhere else. */
export const platformOrder = (region?: string | null): Platform[] => (region === "india" ? ["naukri", "linkedin", "indeed"] : ["linkedin", "naukri", "indeed"]);

// ponytail: limits as the sites enforced them in 2026; update here if a site changes them.
const LIMITS: Record<Platform, { headline: number; about: number }> = {
  linkedin: { headline: 220, about: 2600 },
  naukri: { headline: 250, about: 1000 },
  indeed: { headline: 150, about: 2000 },
};

interface Exp { title: string; company: string; dates: string; description: string }
export interface PlatformProfile {
  platform: Platform; headline: string; about: string; experience: Exp[]; skills: string[];
  location: string; openToWork: boolean | null; extras: Record<string, string>; updatedAt: string;
}
type Status = "pass" | "warn" | "fail";
interface Checks {
  score: number;
  items: { id: string; label: string; status: Status; why: string; fix: string }[];
  searchKeywords: { term: string; inProfile: boolean; where: string[] }[];
  consistency: { field: string; resume: string; profile: string; issue: string }[];
}
interface Rewrite {
  headlines: string[]; about: string; experience: { index: number; before: string; after: string }[];
  skills: { add: string[]; reorder: string[] }; naukri: { resumeHeadline: string; keySkills: string[]; profileSummary: string } | null;
}

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x).trim()).filter(Boolean) : []);
const arr = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
/** Scores may arrive as 0-1 or 0-100; always 0-100. */
const score100 = (v: unknown) => { const n = typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0; return Math.round(Math.min(100, n > 0 && n <= 1 ? n * 100 : n)); };

export function readPlatformProfile(v: unknown, platform: Platform): PlatformProfile {
  const o = obj(v);
  const extras: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(o.extras))) if (s(x)) extras[k] = s(x);
  return {
    platform, headline: s(o.headline), about: s(o.about), location: s(o.location), updatedAt: s(o.updatedAt),
    openToWork: typeof o.openToWork === "boolean" ? o.openToWork : null,
    experience: arr(o.experience).map((e) => ({ title: s(e.title), company: s(e.company), dates: s(e.dates), description: s(e.description) })),
    skills: strs(o.skills), extras,
  };
}
const hasContent = (p: PlatformProfile) => !!(p.headline || p.about || p.experience.length || p.skills.length);

export function readChecks(v: unknown): Checks {
  const o = obj(v);
  return {
    score: score100(o.score),
    items: arr(o.items).map((x, i) => {
      const st = s(x.status);
      return { id: s(x.id) || String(i), label: clean(s(x.label)), status: (st === "pass" || st === "fail" ? st : "warn") as Status, why: clean(s(x.why)), fix: clean(s(x.fix)) };
    }).filter((x) => x.label),
    searchKeywords: arr(o.searchKeywords).map((x) => ({ term: clean(s(x.term)), inProfile: x.inProfile === true, where: strs(x.where) })).filter((x) => x.term),
    consistency: arr(o.consistency).map((x) => ({ field: clean(s(x.field)), resume: clean(s(x.resume)), profile: clean(s(x.profile)), issue: clean(s(x.issue)) })).filter((x) => x.issue || x.field),
  };
}

function readRewrite(v: unknown): Rewrite | null {
  const o = obj(v);
  if (!Object.keys(o).length) return null;
  const sk = obj(o.skills), nk = o.naukri ? obj(o.naukri) : null;
  const r: Rewrite = {
    headlines: strs(o.headlines).slice(0, 3), about: s(o.about).trim(),
    experience: arr(o.experience).map((x, i) => ({ index: typeof x.index === "number" ? x.index : i, before: s(x.before), after: s(x.after) })).filter((x) => x.after),
    skills: { add: strs(sk.add), reorder: strs(sk.reorder) },
    naukri: nk ? { resumeHeadline: s(nk.resumeHeadline), keySkills: strs(nk.keySkills), profileSummary: s(nk.profileSummary) } : null,
  };
  return r.headlines.length || r.about || r.experience.length || r.skills.add.length || r.skills.reorder.length || r.naukri ? r : null;
}

const base = (p: Platform) => `/api/platform-profiles/${p}`;

/** Tabs + one platform panel. `?p=naukri` opens that tab. */
export function PlatformProfiles() {
  const [career] = useProfile();
  const order = platformOrder(career?.region);
  const [tab, setTab] = useState<Platform | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(location.search).get("p");
    if (q === "linkedin" || q === "naukri" || q === "indeed") setTab(q);
  }, []);
  const active = tab ?? (career === undefined ? null : order[0]);
  const pick = (p: Platform) => { setTab(p); history.replaceState(null, "", `/profiles?p=${p}`); };
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const j = (i + d + order.length) % order.length;
    pick(order[j]);
    tabs.current[j]?.focus();
  };

  return (
    <div className="profiles-page" data-testid="profiles">
      <h1>Profiles</h1>
      <p className="lede">Recruiters search LinkedIn, Naukri and Indeed before they open a resume. Bring each profile in, see what a recruiter search finds, and get wording you can paste back.</p>
      <div className="pp-tabs" role="tablist" aria-label="Platform">
        {order.map((p, i) => (
          <button key={p} type="button" role="tab" id={`pp-tab-${p}`} aria-controls="pp-panel" aria-selected={active === p}
            tabIndex={active === p ? 0 : -1} ref={(el) => { tabs.current[i] = el; }} onKeyDown={(e) => onKey(e, i)}
            onClick={() => pick(p)} data-testid={`profile-tab-${p}`}>{platformLabel(p)}</button>
        ))}
      </div>
      <div id="pp-panel" role="tabpanel" aria-labelledby={active ? `pp-tab-${active}` : undefined}>
        {active ? <PlatformPanel key={active} platform={active} /> : <div className="skeleton list-skel" />}
      </div>
    </div>
  );
}

function PlatformPanel({ platform }: { platform: Platform }) {
  const [state, setState] = useState<"loading" | "error" | "ok">("loading");
  const [saved, setSaved] = useState<PlatformProfile | null>(null);
  const [edit, setEdit] = useState<{ p: PlatformProfile; draft: boolean; warnings: string[] } | null>(null);
  const [stamp, setStamp] = useState(0);

  const load = useCallback(() => {
    setState("loading");
    fetch(base(platform)).then(async (r) => {
      if (r.status === 404) { setSaved(null); setState("ok"); return; }
      if (!r.ok) throw r.status;
      const d = obj(await r.json());
      const p = readPlatformProfile(d.profile ?? d, platform);
      setSaved(hasContent(p) ? p : null);
      setState("ok");
    }).catch(() => setState("error"));
  }, [platform]);
  useEffect(load, [load]);

  if (state === "loading") return <div className="skeleton list-skel" aria-busy="true" />;
  if (state === "error") return (
    <div className="error-box" role="alert"><p>Could not load your {platformLabel(platform)} profile.</p><button type="button" className="btn" onClick={load}>Retry</button></div>
  );

  const name = platformLabel(platform);
  return (
    <div className="pp-panel">
      <section className="panel pp-sec" data-testid="profile-import" aria-labelledby={`pp-in-${platform}`}>
        <div className="panel-head">
          <h2 id={`pp-in-${platform}`}>Your {name} profile</h2>
          {saved && !edit && <button type="button" className="btn" onClick={() => setEdit({ p: saved, draft: false, warnings: [] })}><PenLine size={16} aria-hidden="true" /> Edit</button>}
        </div>
        {edit ? (
          <ProfileForm platform={platform} init={edit.p} draft={edit.draft} warnings={edit.warnings}
            onCancel={() => setEdit(null)} onSaved={(p) => { setSaved(p); setEdit(null); setStamp(Date.now()); }} />
        ) : saved ? (
          <>
            <ProfileSummary p={saved} />
            <details className="more">
              <summary>Import again</summary>
              <ImportBox platform={platform} onDraft={(d, w) => setEdit({ p: d, draft: true, warnings: w })} />
            </details>
          </>
        ) : (
          <>
            <ImportBox platform={platform} onDraft={(d, w) => setEdit({ p: d, draft: true, warnings: w })} />
            <button type="button" className="btn ghost" onClick={() => setEdit({ p: readPlatformProfile({}, platform), draft: false, warnings: [] })} data-testid="profile-manual">
              <PenLine size={16} aria-hidden="true" /> Type it in instead
            </button>
          </>
        )}
      </section>
      {saved && !edit && (
        <>
          <ChecksPanel platform={platform} stamp={stamp} />
          <RewritePanel platform={platform} />
        </>
      )}
    </div>
  );
}

function ProfileSummary({ p }: { p: PlatformProfile }) {
  const when = Date.parse(p.updatedAt);
  return (
    <div className="pp-summary">
      {p.headline && <p className="pp-headline">{p.headline}</p>}
      <p className="meta">
        {[p.location, `${p.experience.length} ${p.experience.length === 1 ? "role" : "roles"}`, `${p.skills.length} ${p.skills.length === 1 ? "skill" : "skills"}`,
          p.openToWork === true ? "Open to work" : null,
          Number.isFinite(when) ? `Updated ${new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : null].filter(Boolean).join(" · ")}
      </p>
      {p.about && <p className="pp-about">{p.about}</p>}
    </div>
  );
}

const STEPS: Record<Platform, string[]> = {
  linkedin: ["Open your own profile on linkedin.com (desktop site).", "Click More under your name.", "Choose Save to PDF and wait for the download.", "Upload that PDF here."],
  naukri: ["Open your profile on naukri.com.", "Select everything from Resume headline down to Key skills and copy it.", "Paste it below."],
  indeed: ["Open your profile on indeed.com.", "Copy the headline, summary, work experience and skills.", "Paste it below."],
};
const PASTED = "pasted-profile.txt";

function ImportBox({ platform, onDraft }: { platform: Platform; onDraft: (d: PlatformProfile, warnings: string[]) => void }) {
  const [st, setSt] = useState<{ s: "idle" | "uploading" | "error"; msg?: string } | { s: "parsing"; id: string }>({ s: "idle" });
  const [paste, setPaste] = useState<string | null>(platform === "linkedin" ? null : "");
  const input = useRef<HTMLInputElement>(null);

  async function upload(f: File | undefined) {
    if (!f) return;
    if (!/\.(pdf|txt)$/i.test(f.name)) { setSt({ s: "error", msg: "Use the PDF from Save to PDF, or paste the text." }); return; }
    if (f.size > 5 * 1024 * 1024) { setSt({ s: "error", msg: "That file is over 5 MB. The limit is 5 MB." }); return; }
    setSt({ s: "uploading" });
    const body = new FormData();
    body.append("file", f);
    try {
      const r = await fetch(`${base(platform)}/import`, { method: "POST", body });
      const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !d.id) throw new Error(friendlyError(d.error, r.status === 429 ? "Too many imports today. Try again tomorrow." : "That file could not be read."));
      setSt({ s: "parsing", id: d.id });
    } catch (e) {
      setSt({ s: "error", msg: e instanceof Error && e.message ? e.message : "Could not reach the server." });
    }
    if (input.current) input.current.value = "";
  }

  const parsing = st.s === "parsing" ? st.id : null;
  useEffect(() => {
    if (!parsing) return;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`${base(platform)}/import/${parsing}`).catch(() => null);
      if (stop || !r) return;
      const d = obj(await r.json().catch(() => ({})));
      if (d.draft && typeof d.draft === "object") {
        stop = true;
        setSt({ s: "idle" });
        onDraft(readPlatformProfile(d.draft, platform), strs(d.warnings));
      } else if (d.status === "failed" || r.status === 404) {
        stop = true;
        setSt({ s: "error", msg: friendlyError(d.error, "We could not find a profile in that file. Try pasting the text.") });
      }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [parsing, platform, onDraft]);

  const busy = st.s === "uploading" || st.s === "parsing";
  return (
    <div className="import pp-import">
      <ol className="pp-steps">{STEPS[platform].map((t) => <li key={t}>{t}</li>)}</ol>
      {platform === "linkedin" && (
        <label className="dropzone" data-busy={busy || undefined}>
          <input ref={input} type="file" className="sr-only" accept=".pdf,.txt,application/pdf,text/plain" data-testid="profile-upload" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          {busy ? <Loader2 size={22} className="spin" aria-hidden="true" /> : <FileUp size={22} aria-hidden="true" />}
          <span className="dz-text"><strong>{busy ? "Reading your profile…" : "Upload the LinkedIn PDF"}</strong><small>PDF up to 5 MB. We read the text and don&apos;t keep the file.</small></span>
        </label>
      )}
      {paste === null ? (
        <button type="button" className="btn ghost import-paste-toggle" disabled={busy} onClick={() => setPaste("")} data-testid="profile-paste"><ClipboardPaste size={16} aria-hidden="true" /> Paste text instead</button>
      ) : (
        <form className="import-paste" onSubmit={(e) => {
          e.preventDefault();
          const t = paste.trim();
          if (t.replace(/\s/g, "").length < 50) { setSt({ s: "error", msg: "Paste the whole profile, not just a line or two." }); return; }
          upload(new File([t], PASTED, { type: "text/plain" }));
        }}>
          <label className="field"><span>Profile text</span>
            <textarea rows={8} maxLength={30000} value={paste} onChange={(e) => setPaste(e.target.value)} disabled={busy} data-testid="profile-paste-text"
              placeholder={`Paste your ${platformLabel(platform)} profile: headline, about, experience, skills.`} />
          </label>
          <div className="row">
            <button type="submit" className="btn primary" disabled={busy || !paste.trim()} data-testid="profile-paste-submit">{busy ? "Reading…" : "Read my profile"}</button>
            {platform === "linkedin" && <button type="button" className="btn ghost" disabled={busy} onClick={() => setPaste(null)}>Cancel</button>}
          </div>
        </form>
      )}
      <p className={st.s === "error" ? "error" : "meta"} role={st.s === "error" ? "alert" : "status"} aria-live="polite" data-testid="profile-import-status">
        {st.s === "uploading" ? "Uploading…" : st.s === "parsing" ? "Reading your profile. This usually takes under a minute." : st.s === "error" ? st.msg : ""}
      </p>
    </div>
  );
}

function ProfileForm({ platform, init, draft, warnings, onCancel, onSaved }: {
  platform: Platform; init: PlatformProfile; draft: boolean; warnings: string[]; onCancel: () => void; onSaved: (p: PlatformProfile) => void;
}) {
  const [p, setP] = useState(init);
  const [skills, setSkills] = useState(init.skills.join(", "));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (q: Partial<PlatformProfile>) => setP((x) => ({ ...x, ...q }));
  const setExp = (i: number, q: Partial<Exp>) => set({ experience: p.experience.map((e, k) => (k === i ? { ...e, ...q } : e)) });
  const lim = LIMITS[platform];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const body = { ...p, skills: skills.split(/[,\n]/).map((x) => x.trim()).filter(Boolean), experience: p.experience.filter((x) => x.title || x.company || x.description) };
    const { ok, data } = await send<{ profile?: unknown }>(base(platform), "PUT", body);
    setBusy(false);
    if (!ok) { setErr(friendlyError(data.error, "Could not save. Try again.")); return; }
    const back = readPlatformProfile(data.profile ?? data, platform);
    onSaved(hasContent(back) ? back : { ...body, updatedAt: new Date().toISOString() });
  }

  return (
    <form className="pp-form" onSubmit={save} data-testid="profile-form">
      {draft && (
        <div className="import-review" role="region" aria-label="Imported profile" data-testid="profile-draft">
          <strong>Check everything before saving</strong>
          <p>We filled this in from your {platformLabel(platform)} profile. Fix anything we read wrong, then save.</p>
          {warnings.length > 0 && <ul>{warnings.slice(0, 6).map((w, i) => <li key={i}>{clean(w)}</li>)}</ul>}
        </div>
      )}
      <label className="field"><span>Headline <Count n={p.headline.length} max={lim.headline} /></span>
        <input value={p.headline} onChange={(e) => set({ headline: e.target.value })} data-testid="profile-field-headline" />
      </label>
      <label className="field"><span>About <Count n={p.about.length} max={lim.about} /></span>
        <textarea rows={6} value={p.about} onChange={(e) => set({ about: e.target.value })} />
      </label>
      <div className="grid-2">
        <label className="field"><span>Location</span><input value={p.location} onChange={(e) => set({ location: e.target.value })} placeholder="City, Country" /></label>
        <label className="field"><span>Open to work</span>
          <select value={p.openToWork === null ? "" : String(p.openToWork)} onChange={(e) => set({ openToWork: e.target.value === "" ? null : e.target.value === "true" })}>
            <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
          </select>
        </label>
      </div>
      <fieldset className="bullets">
        <legend>Experience</legend>
        {p.experience.map((x, i) => (
          <div key={i} className="entry pp-exp">
            <div className="grid-2">
              <label className="field"><span>Title</span><input value={x.title} onChange={(e) => setExp(i, { title: e.target.value })} /></label>
              <label className="field"><span>Company</span><input value={x.company} onChange={(e) => setExp(i, { company: e.target.value })} /></label>
            </div>
            <label className="field"><span>Dates</span><input value={x.dates} onChange={(e) => setExp(i, { dates: e.target.value })} placeholder="Mar 2022 – Present" /></label>
            <label className="field"><span>Description</span><textarea rows={3} value={x.description} onChange={(e) => setExp(i, { description: e.target.value })} /></label>
            <button type="button" className="btn ghost" onClick={() => set({ experience: p.experience.filter((_, k) => k !== i) })}><X size={16} aria-hidden="true" /> Remove this role</button>
          </div>
        ))}
        <button type="button" className="btn add" onClick={() => set({ experience: [...p.experience, { title: "", company: "", dates: "", description: "" }] })}><Plus size={16} aria-hidden="true" /> Add role</button>
      </fieldset>
      <label className="field"><span>Skills, separated with commas</span>
        <textarea rows={3} value={skills} onChange={(e) => setSkills(e.target.value)} />
      </label>
      {Object.keys(p.extras).length > 0 && (
        <fieldset className="bullets">
          <legend>Other fields</legend>
          {Object.entries(p.extras).map(([k, v]) => (
            <label key={k} className="field"><span>{k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())}</span>
              <input value={v} onChange={(e) => set({ extras: { ...p.extras, [k]: e.target.value } })} />
            </label>
          ))}
        </fieldset>
      )}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy} data-testid="profile-save">{busy ? "Saving…" : draft ? "Save this profile" : "Save"}</button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>{draft ? "Discard" : "Cancel"}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
    </form>
  );
}

function Count({ n, max }: { n: number; max: number }) {
  return <small className="pp-count" data-over={n > max || undefined}>{n.toLocaleString()} / {max.toLocaleString()}</small>;
}

const GROUPS: { status: Status; label: string }[] = [
  { status: "fail", label: "Must fix" }, { status: "warn", label: "Improve" }, { status: "pass", label: "Good" },
];

function useJobGoals() {
  const [goals, setGoals] = useState<{ id: string; title: string }[] | null>(null);
  useEffect(() => {
    fetch("/api/goals").then((r) => (r.ok ? r.json() : null)).then((d: { goals?: { id: string; title: string; kind?: unknown; isJob?: unknown }[] } | null) => {
      setGoals((d?.goals ?? []).filter((g) => g.kind === "job" || g.kind === "interview" || g.isJob === true));
    }).catch(() => setGoals([]));
  }, []);
  return goals;
}

function GoalPick({ goals, value, onChange, testid }: { goals: { id: string; title: string }[] | null; value: string; onChange: (v: string) => void; testid: string }) {
  if (!goals?.length) return null;
  return (
    <label className="field pp-goal"><span>Compare with job goal</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
        <option value="">Your career profile</option>
        {goals.map((g) => <option key={g.id} value={g.id}>{clean(g.title)}</option>)}
      </select>
    </label>
  );
}

function ChecksPanel({ platform, stamp }: { platform: Platform; stamp: number }) {
  const goals = useJobGoals();
  const [goalId, setGoalId] = useState("");
  const [c, setC] = useState<{ s: "loading" | "error" } | { s: "done"; c: Checks }>({ s: "loading" });
  const load = useCallback(() => {
    setC({ s: "loading" });
    fetch(`${base(platform)}/checks${goalId ? `?goalId=${encodeURIComponent(goalId)}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => setC({ s: "done", c: readChecks(d) })).catch(() => setC({ s: "error" }));
  }, [platform, goalId]);
  useEffect(load, [load, stamp]);

  const x = c.s === "done" ? c.c : null;
  const name = platformLabel(platform);
  return (
    <section className="panel pp-sec" data-testid="profile-checks" aria-labelledby={`pp-ck-${platform}`} aria-busy={c.s === "loading"}>
      <div className="panel-head">
        <h2 id={`pp-ck-${platform}`}>Checks</h2>
        <button type="button" className="btn ghost" onClick={load} disabled={c.s === "loading"} aria-label="Run the checks again">
          <RefreshCw size={16} aria-hidden="true" className={c.s === "loading" ? "spin" : undefined} /> {c.s === "loading" ? "Checking" : "Re-check"}
        </button>
      </div>
      <GoalPick goals={goals} value={goalId} onChange={setGoalId} testid="profile-checks-goal" />
      {c.s === "error" && <p className="error" role="alert">Could not run the checks. Try Re-check in a moment.</p>}
      {c.s === "loading" && <div className="skeleton list-skel" />}
      {x && (
        <div className="pp-checks">
          <div className="pp-score">
            <ProgressRing value={x.score / 100} size={88} label={`${name} profile score`} />
            <p className="meta">How complete and searchable your {name} profile is{goalId ? " for this job" : ""}. {x.items.filter((i) => i.status === "fail").length} must-fix, {x.items.filter((i) => i.status === "warn").length} to improve.</p>
          </div>
          {GROUPS.map((g) => {
            const items = x.items.filter((i) => i.status === g.status);
            if (!items.length) return null;
            const list = (
              <ul className="pp-items">
                {items.map((i) => (
                  <li key={i.id} data-status={i.status}>
                    <p className="pp-item-h">{i.status === "pass" ? <Check size={16} aria-hidden="true" /> : <TriangleAlert size={16} aria-hidden="true" />}<strong>{i.label}</strong></p>
                    {i.why && <p className="pp-why">{i.why}</p>}
                    {i.fix && i.status !== "pass" && <p className="pp-fix"><span>How to fix:</span> {i.fix}</p>}
                  </li>
                ))}
              </ul>
            );
            return g.status === "pass" ? (
              <details key={g.status} className="pp-group more"><summary>{g.label} ({items.length})</summary>{list}</details>
            ) : (
              <div key={g.status} className="pp-group"><h3>{g.label} <span className="meta">{items.length}</span></h3>{list}</div>
            );
          })}
          {x.searchKeywords.length > 0 && (
            <div className="pp-group">
              <h3>Recruiter search keywords</h3>
              <p className="meta">Terms recruiters type when they look for someone like you. Add the missing ones only where they are true.</p>
              <ul className="pp-kw" data-testid="profile-keywords">
                {[...x.searchKeywords].sort((a, b) => Number(a.inProfile) - Number(b.inProfile)).map((k) => (
                  <li key={k.term} data-in={k.inProfile || undefined}>
                    {k.inProfile ? <Check size={16} aria-hidden="true" /> : <CircleDashed size={16} aria-hidden="true" />}
                    <span>{k.term}</span>
                    <small>{k.inProfile ? (k.where.length ? `in ${k.where.join(", ")}` : "in profile") : "missing"}</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {x.consistency.length > 0 && (
            <div className="pp-group">
              <h3>Differences from your resume</h3>
              <p className="meta">Recruiters compare the two. Titles and dates that disagree raise questions.</p>
              <ul className="pp-items">
                {x.consistency.map((k, i) => (
                  <li key={i} data-status="warn">
                    <p className="pp-item-h"><TriangleAlert size={16} aria-hidden="true" /><strong>{k.field || "Mismatch"}</strong></p>
                    <dl className="pp-cmp">
                      <div><dt>Resume</dt><dd>{k.resume || "(empty)"}</dd></div>
                      <div><dt>{name}</dt><dd>{k.profile || "(empty)"}</dd></div>
                    </dl>
                    {k.issue && <p className="pp-why">{k.issue}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!x.items.length && !x.searchKeywords.length && !x.consistency.length && <p className="muted">No checks came back. Try Re-check.</p>}
        </div>
      )}
    </section>
  );
}

function useCopy() {
  const [copied, setCopied] = useState("");
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(""), 2000); return () => clearTimeout(t); }, [copied]);
  const copy = (key: string, text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(key), () => setCopied(""));
  return { copied, copy };
}
function CopyBtn({ k, text, c, label = "Copy" }: { k: string; text: string; c: ReturnType<typeof useCopy>; label?: string }) {
  return (
    <button type="button" className="btn" onClick={() => c.copy(k, text)} disabled={!text.trim()}>
      {c.copied === k ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {c.copied === k ? "Copied" : label}
    </button>
  );
}

function RewritePanel({ platform }: { platform: Platform }) {
  const goals = useJobGoals();
  const [goalId, setGoalId] = useState("");
  const [ph, setPh] = useState<{ s: "idle" | "running" } | { s: "failed"; msg: string } | { s: "done"; r: Rewrite }>({ s: "idle" });
  const url = `${base(platform)}/rewrite`;

  // GET returns the latest run: running keeps polling, a result is shown, nothing means idle.
  const poll = useCallback(async (initial: boolean) => {
    const r = await fetch(url).catch(() => null);
    if (!r?.ok) return initial ? "idle" : "wait";
    const d = obj(await r.json().catch(() => ({})));
    const res = readRewrite(d.result);
    if (res && d.status !== "running" && d.status !== "queued") { setPh({ s: "done", r: res }); return "done"; }
    if (d.status === "failed") { if (!initial) setPh({ s: "failed", msg: friendlyError(d.error, "The suggestions stopped before they finished. Try again.") }); return "done"; }
    if (d.status === "running" || d.status === "queued" || d.status === "pending") { setPh({ s: "running" }); return "wait"; }
    return initial ? "idle" : "wait";
  }, [url]);
  useEffect(() => { poll(true); }, [poll]);

  const running = ph.s === "running";
  useEffect(() => {
    if (!running) return;
    let stop = false;
    const t = setInterval(async () => { if (!stop && (await poll(false)) === "done") clearInterval(t); }, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [running, poll]);

  async function start() {
    setPh({ s: "running" });
    const { ok, status, data } = await send(url, "POST", goalId ? { goalId } : {});
    if (!ok) setPh({ s: "failed", msg: friendlyError(data.error, status === 429 ? "You have reached today's limit. Try again tomorrow." : "Could not start. Try again.") });
  }

  return (
    <section className="panel pp-sec" data-testid="profile-rewrite" aria-labelledby={`pp-rw-${platform}`}>
      <div className="panel-head"><h2 id={`pp-rw-${platform}`}>Improve</h2></div>
      <p className="tailor-promise">Primer only uses facts from your resume and profile; copy the parts you like into LinkedIn/Naukri/Indeed yourself.</p>
      {ph.s !== "running" && (
        <div className="pp-start">
          <GoalPick goals={goals} value={goalId} onChange={setGoalId} testid="profile-rewrite-goal" />
          <button type="button" className={ph.s === "done" ? "btn" : "btn primary"} onClick={start} data-testid="profile-rewrite-start">
            <Sparkles size={16} aria-hidden="true" /> {ph.s === "done" ? "Suggest again" : "Suggest improvements"}
          </button>
        </div>
      )}
      {ph.s === "failed" && <p className="error" role="alert">{ph.msg}</p>}
      {ph.s === "running" && (
        <div className="tailor-running" role="status" data-testid="profile-rewrite-running">
          <p><Loader2 size={18} className="spin" aria-hidden="true" /> Reading your resume and {platformLabel(platform)} profile, then writing suggestions.</p>
          <div className="bar indeterminate" aria-hidden="true"><i /></div>
          <p className="meta">On a local model this can take a few minutes; you can leave this page.</p>
        </div>
      )}
      {ph.s === "done" && <RewriteView key={JSON.stringify(ph.r).length} platform={platform} r={ph.r} />}
    </section>
  );
}

function RewriteView({ platform, r }: { platform: Platform; r: Rewrite }) {
  const lim = LIMITS[platform];
  const c = useCopy();
  const [pick, setPick] = useState(0);
  const [about, setAbout] = useState(r.about);
  return (
    <div className="pp-rewrite">
      {r.headlines.length > 0 && (
        <fieldset className="pp-block">
          <legend>Headline: pick one</legend>
          {r.headlines.map((h, i) => (
            <label key={i} className="pf-opt" data-testid={`profile-headline-${i}`}>
              <input type="radio" name={`pp-h-${platform}`} checked={pick === i} onChange={() => setPick(i)} />
              <span className="pf-opt-text">{h}<Count n={h.length} max={lim.headline} /></span>
            </label>
          ))}
          <CopyBtn k="headline" text={r.headlines[pick] ?? ""} c={c} label="Copy headline" />
        </fieldset>
      )}
      {r.about && (
        <div className="pp-block">
          <label className="field"><span>About <Count n={about.length} max={lim.about} /></span>
            <textarea rows={8} value={about} onChange={(e) => setAbout(e.target.value)} data-testid="profile-about" />
          </label>
          <CopyBtn k="about" text={about} c={c} label="Copy About" />
        </div>
      )}
      {r.experience.length > 0 && (
        <div className="pp-block">
          <h3>Experience</h3>
          <ol className="suggestions">
            {r.experience.map((x, i) => (
              <li key={i}>
                <p className="meta">Role {x.index + 1}</p>
                <p className="diff lines">{x.before && <del>{x.before}</del>}<ins>{x.after}</ins></p>
                <CopyBtn k={`exp-${i}`} text={x.after} c={c} />
              </li>
            ))}
          </ol>
        </div>
      )}
      {(r.skills.add.length > 0 || r.skills.reorder.length > 0) && (
        <div className="pp-block">
          <h3>Skills</h3>
          {r.skills.add.length > 0 && <><p className="meta">Add these; your resume already shows them.</p><ul className="kw kw-miss">{r.skills.add.map((k) => <li key={k}>{k}</li>)}</ul></>}
          {r.skills.reorder.length > 0 && <><p className="meta">Put these first, in this order.</p><ol className="pp-order">{r.skills.reorder.map((k) => <li key={k}>{k}</li>)}</ol></>}
        </div>
      )}
      {r.naukri && (
        <div className="pp-block" data-testid="profile-naukri">
          <h3>Naukri fields</h3>
          {r.naukri.resumeHeadline && (
            <div className="pp-field"><p className="pp-field-h"><strong>Resume headline</strong><Count n={r.naukri.resumeHeadline.length} max={LIMITS.naukri.headline} /></p>
              <p>{r.naukri.resumeHeadline}</p><CopyBtn k="nk-h" text={r.naukri.resumeHeadline} c={c} /></div>
          )}
          {r.naukri.keySkills.length > 0 && (
            <div className="pp-field"><p className="pp-field-h"><strong>Key skills</strong></p>
              <ul className="kw">{r.naukri.keySkills.map((k) => <li key={k}>{k}</li>)}</ul><CopyBtn k="nk-s" text={r.naukri.keySkills.join(", ")} c={c} /></div>
          )}
          {r.naukri.profileSummary && (
            <div className="pp-field"><p className="pp-field-h"><strong>Profile summary</strong><Count n={r.naukri.profileSummary.length} max={LIMITS.naukri.about} /></p>
              <p>{r.naukri.profileSummary}</p><CopyBtn k="nk-p" text={r.naukri.profileSummary} c={c} /></div>
          )}
        </div>
      )}
      <p className="meta">Nothing here is posted anywhere. <Link href="/resume">Your resume</Link> stays as it is.</p>
    </div>
  );
}

/** Per-platform score for the dashboard: null while loading; score null = profile saved but checks unavailable. */
export function usePlatformScores() {
  const [rows, setRows] = useState<{ platform: Platform; has: boolean; score: number | null }[] | null>(null);
  useEffect(() => {
    let stop = false;
    Promise.all(PLATFORMS.map(async ({ value: p }) => {
      const r = await fetch(base(p)).catch(() => null);
      if (!r?.ok) return { platform: p, has: false, score: null };
      const d = obj(await r.json().catch(() => ({})));
      if (!hasContent(readPlatformProfile(d.profile ?? d, p))) return { platform: p, has: false, score: null };
      const c = await fetch(`${base(p)}/checks`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      return { platform: p, has: true, score: c ? readChecks(c).score : null };
    })).then((x) => { if (!stop) setRows(x); });
    return () => { stop = true; };
  }, []);
  return rows;
}
