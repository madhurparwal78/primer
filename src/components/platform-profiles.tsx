"use client";

// Platform profiles hub: every platform comes from the registry (/api/platforms); one generic page per platform
// renders its registry fields, then the same import -> checks -> improve flow.
// /api/platforms and /api/platform-profiles/** are owned by the backend module, so every response is coerced before rendering.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, ChevronRight, CircleDashed, ClipboardPaste, Copy, FileUp, Loader2, PenLine, Plus, RefreshCw, Search, Sparkles, TriangleAlert, X } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { clean } from "@/components/text";
import { ProgressRing } from "@/components/progress-ring";
import { useProfile } from "@/components/career-profile";

export type Platform = string;
type Relevance = "core" | "useful" | "optional";
type Kind = "text" | "long" | "list" | "roles" | "bool";
interface Field { key: string; label: string; kind: Kind; max?: number; required: boolean }
interface Rule { id: string; label: string; level: "fail" | "warn"; why: string; source: string }
/** A /api/platforms entry; fields, rules and steps are only in the /api/platforms/[id] view (empty until loaded). */
export interface PlatformInfo { id: string; name: string; url: string; category: string; why: string; relevance: Relevance; fields: Field[]; rules: Rule[]; steps: string[]; pdf: boolean }

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x).trim()).filter(Boolean) : []);
const arr = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
const humanize = (k: string) => k.replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

// Profile keys the backend stores at the top level; any other registry field lives in `extras`.
const KIND_OF: Record<string, Kind> = { headline: "text", about: "long", location: "text", openToWork: "bool", experience: "roles", skills: "list" };

/** A registry FieldSpec {key, label, maxLen?, maxItems?, required?}. */
function readField(v: unknown): Field | null {
  const o = obj(v), key = s(o.key);
  if (!key) return null;
  const items = num(o.maxItems), len = num(o.maxLen);
  const kind = KIND_OF[key] ?? (items ? "list" : len && len > 300 ? "long" : "text");
  return { key, label: clean(s(o.label)) || humanize(key), kind, max: kind === "list" ? items : len, required: o.required === true };
}

const REL: Relevance[] = ["core", "useful", "optional"];
const REL_LABEL: Record<Relevance, string> = { core: "Core for you", useful: "Useful", optional: "Optional" };

export function readPlatform(v: unknown): PlatformInfo | null {
  const o = obj(v), id = s(o.id);
  if (!id) return null;
  const rel = s(o.relevance) as Relevance;
  return {
    id, name: clean(s(o.name)) || humanize(id), category: humanize(s(o.category)) || "Other", why: clean(s(o.whyItMatters)),
    url: /^https?:\/\//.test(s(o.url)) ? s(o.url) : "",
    relevance: REL.includes(rel) ? rel : "optional",
    fields: arr(o.fields).map(readField).filter((x): x is Field => !!x),
    rules: arr(o.rules).map((r) => ({ id: s(r.id), label: clean(s(r.label)), level: (s(r.level) === "fail" ? "fail" : "warn") as Rule["level"], why: clean(s(r.why)), source: s(r.source) })).filter((r) => r.label),
    // importSteps: [{format, steps}] in registry order; the first format is the one the upload box leads with.
    steps: strs(arr(o.importSteps)[0]?.steps).map(clean),
    pdf: strs(o.importFormats).some((f) => f.endsWith("pdf")),
  };
}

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
  skills: { add: string[]; reorder: string[] };
}

export function readPlatformProfile(v: unknown, platform: Platform): PlatformProfile {
  const o = obj(v);
  const extras: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(o.extras))) if (s(x) && !(k in KIND_OF)) extras[k] = s(x);
  return {
    platform, headline: s(o.headline), about: s(o.about), location: s(o.location), updatedAt: s(o.updatedAt),
    openToWork: typeof o.openToWork === "boolean" ? o.openToWork : null,
    experience: arr(o.experience).map((e) => ({ title: s(e.title), company: s(e.company), dates: s(e.dates), description: s(e.description) })),
    skills: strs(o.skills), extras,
  };
}
const hasContent = (p: PlatformProfile) => !!(p.headline || p.about || p.experience.length || p.skills.length || Object.keys(p.extras).length);

export function readChecks(v: unknown): Checks {
  const o = obj(v);
  return {
    score: Math.round(Math.min(100, Math.max(0, Number(o.score) || 0))),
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
  const sk = obj(o.skills);
  const r: Rewrite = {
    headlines: strs(o.headlines).slice(0, 3), about: s(o.about).trim(),
    experience: arr(o.experience).map((x, i) => ({ index: typeof x.index === "number" ? x.index : i, before: s(x.before), after: s(x.after) })).filter((x) => x.after),
    skills: { add: strs(sk.add), reorder: strs(sk.reorder) },
  };
  return r.headlines.length || r.about || r.experience.length || r.skills.add.length || r.skills.reorder.length ? r : null;
}

const base = (p: Platform) => `/api/platform-profiles/${encodeURIComponent(p)}`;
const ADDED = "primer.platforms.added";
// ponytail: added platforms live in this browser only; move to the server if people switch devices.
const readAdded = (): string[] => { try { return strs(JSON.parse(localStorage.getItem(ADDED) ?? "[]")); } catch { return []; } };
const remember = (id: string) => { try { const a = readAdded(); if (!a.includes(id)) localStorage.setItem(ADDED, JSON.stringify([...a, id])); } catch {} };

/** The ranked registry (/api/platforms, for the caller's career profile); null while loading, "error" if unreachable. */
export function usePlatforms() {
  const [list, setList] = useState<PlatformInfo[] | null | "error">(null);
  const load = useCallback(() => {
    setList(null);
    fetch("/api/platforms").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => setList(arr(obj(d).platforms).map(readPlatform).filter((x): x is PlatformInfo => !!x)), () => setList("error"));
  }, []);
  useEffect(load, [load]);
  return { list, reload: load };
}

/** `/profiles` is the hub; `/profiles?p=<id>` opens one platform. */
export function PlatformProfiles() {
  const { list, reload } = usePlatforms();
  const [career] = useProfile();
  const [sel, setSel] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const read = () => setSel(new URLSearchParams(location.search).get("p"));
    read();
    addEventListener("popstate", read);
    return () => removeEventListener("popstate", read);
  }, []);
  const go = (id: string | null) => { history.pushState(null, "", id ? `/profiles?p=${encodeURIComponent(id)}` : "/profiles"); setSel(id); scrollTo(0, 0); };

  if (list === "error") return (
    <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1>
      <div className="error-box" role="alert"><p>Could not load the platforms.</p><button type="button" className="btn" onClick={reload}>Retry</button></div>
    </div>
  );
  if (sel === undefined || !list || career === undefined) return <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1><div className="skeleton list-skel" aria-busy="true" /></div>;
  if (sel) {
    const info = list.find((p) => p.id === sel);
    return info ? <PlatformPage key={sel} info={info} onBack={() => go(null)} /> : (
      <div className="profiles-page" data-testid="profiles"><h1>Profiles</h1><p className="error" role="alert">There is no platform called “{sel}”. <a href="/profiles" onClick={(e) => { e.preventDefault(); go(null); }}>See all platforms</a></p></div>
    );
  }
  return <Hub list={list} personal={!!career} open={(id) => { remember(id); go(id); }} />;
}

function Hub({ list, personal, open }: { list: PlatformInfo[]; personal: boolean; open: (id: string) => void }) {
  const [added, setAdded] = useState<string[]>([]);
  useEffect(() => setAdded(readAdded()), []);
  const mine = list.filter((p) => p.relevance !== "optional" || added.includes(p.id));
  const rest = list.filter((p) => !mine.includes(p));
  const href = (id: string) => `/profiles?p=${encodeURIComponent(id)}`;
  const nav = (e: React.MouseEvent, id: string) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); open(id); };

  return (
    <div className="profiles-page" data-testid="profiles">
      <h1>Profiles</h1>
      <p className="lede">Recruiters search these sites before they open a resume. Pick a platform to bring your profile in, see what a search finds and get wording you can paste back.</p>
      {!personal && <p className="notice" data-testid="platforms-generic">These are all the platforms. <Link href="/settings#profile">Set your target role and region</Link> to see which ones matter for you.</p>}
      {/* In the API's ranking order: most relevant for the user's role and region first. */}
      <ul className="pp-list">
        {mine.map((p) => (
          <li key={p.id}>
            <a href={href(p.id)} onClick={(e) => nav(e, p.id)} className="pp-row" data-testid={`platform-${p.id}`}>
              <span className="pp-row-main">
                <span className="pp-row-h"><strong>{p.name}</strong>{personal && <span className="pill" data-rel={p.relevance}>{REL_LABEL[p.relevance]}</span>}</span>
                <span className="pp-row-why">{p.category}{p.why ? ` · ${p.why}` : ""}</span>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
      {rest.length > 0 && <AddPlatform rest={rest} open={open} />}
    </div>
  );
}

function AddPlatform({ rest, open }: { rest: PlatformInfo[]; open: (id: string) => void }) {
  const [q, setQ] = useState("");
  const t = q.trim().toLowerCase();
  const hits = rest.filter((p) => !t || `${p.name} ${p.category}`.toLowerCase().includes(t));
  return (
    <section className="panel pp-add" aria-labelledby="pp-add-h" data-testid="platform-picker">
      <h2 id="pp-add-h">Add a platform</h2>
      <p className="muted">Less common for your role, but worth it if you use them.</p>
      <label className="field pp-search"><span className="sr-only">Find a platform</span>
        <Search size={16} aria-hidden="true" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${rest.length} platforms`} data-testid="platform-search" />
      </label>
      <ul className="pp-pick" aria-live="polite">
        {hits.map((p) => (
          <li key={p.id}>
            <span className="pp-row-main"><strong>{p.name}</strong><span className="meta">{p.category}{p.why ? ` · ${p.why}` : ""}</span></span>
            <button type="button" className="btn" onClick={() => open(p.id)} aria-label={`Add ${p.name}`} data-testid={`platform-add-${p.id}`}><Plus size={16} aria-hidden="true" /> Add</button>
          </li>
        ))}
        {!hits.length && <li className="muted">No platform matches “{q.trim()}”.</li>}
      </ul>
    </section>
  );
}

function PlatformPage({ info, onBack }: { info: PlatformInfo; onBack: () => void }) {
  // Fields, rules and import steps come from the full registry view; relevance stays the ranked list's.
  const [full, setFull] = useState<PlatformInfo | null | "error">(null);
  const load = useCallback(() => {
    setFull(null);
    fetch(`/api/platforms/${encodeURIComponent(info.id)}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => { const p = readPlatform(obj(d).platform); setFull(p ? { ...p, relevance: info.relevance } : "error"); }, () => setFull("error"));
  }, [info.id, info.relevance]);
  useEffect(load, [load]);

  return (
    <div className="profiles-page" data-testid="profiles">
      <a href="/profiles" className="btn ghost pp-back" onClick={(e) => { e.preventDefault(); onBack(); }} data-testid="platform-back"><ArrowLeft size={16} aria-hidden="true" /> All platforms</a>
      <h1>{info.name}</h1>
      {info.why && <p className="lede">{info.why}{info.url && <> <a href={info.url} target="_blank" rel="noreferrer">Open {info.name}</a></>}</p>}
      {full === "error" ? <div className="error-box" role="alert"><p>Could not load {info.name}.</p><button type="button" className="btn" onClick={load}>Retry</button></div>
        : full ? <PlatformPanel info={full} /> : <div className="skeleton list-skel" aria-busy="true" />}
      {full && full !== "error" && full.rules.length > 0 && <RulesList info={full} />}
    </div>
  );
}

/** What the checks look for on this platform, each with the page it comes from. */
function RulesList({ info }: { info: PlatformInfo }) {
  return (
    <details className="panel more pp-rules" data-testid="platform-rules">
      <summary>What Primer checks on {info.name} ({info.rules.length})</summary>
      <ul className="pp-items">
        {info.rules.map((r) => (
          <li key={r.id} data-status={r.level}>
            <p className="pp-item-h"><strong>{r.label}</strong><span className="meta">{r.level === "fail" ? "Must fix" : "Improve"}</span></p>
            {r.why && !r.why.includes("{") && <p className="pp-why">{r.why.replace(/^./, (c) => c.toUpperCase())}</p>}
            {/^https?:\/\//.test(r.source) && <a className="meta" href={r.source} target="_blank" rel="noreferrer">Source</a>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function PlatformPanel({ info }: { info: PlatformInfo }) {
  const platform = info.id;
  const [state, setState] = useState<"loading" | "error" | "ok">("loading");
  const [saved, setSaved] = useState<PlatformProfile | null>(null);
  const [edit, setEdit] = useState<{ p: PlatformProfile; draft: boolean; warnings: string[] } | null>(null);
  const [stamp, setStamp] = useState(0);
  const fields = info.fields;

  const load = useCallback(() => {
    setState("loading");
    fetch(base(platform)).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => {
      const p = obj(d).profile ? readPlatformProfile(obj(d).profile, platform) : null;
      setSaved(p && hasContent(p) ? p : null);
      setState("ok");
    }).catch(() => setState("error"));
  }, [platform]);
  useEffect(load, [load]);

  if (state === "loading") return <div className="skeleton list-skel" aria-busy="true" />;
  if (state === "error") return (
    <div className="error-box" role="alert"><p>Could not load your {info.name} profile.</p><button type="button" className="btn" onClick={load}>Retry</button></div>
  );

  const toDraft = (d: PlatformProfile, w: string[]) => setEdit({ p: d, draft: true, warnings: w });
  return (
    <div className="pp-panel">
      <section className="panel pp-sec" data-testid="profile-import" aria-labelledby={`pp-in-${platform}`}>
        <div className="panel-head">
          <h2 id={`pp-in-${platform}`}>Your {info.name} profile</h2>
          {saved && !edit && <button type="button" className="btn" onClick={() => setEdit({ p: saved, draft: false, warnings: [] })}><PenLine size={16} aria-hidden="true" /> Edit</button>}
        </div>
        {edit ? (
          <ProfileForm info={info} fields={fields} init={edit.p} draft={edit.draft} warnings={edit.warnings}
            onCancel={() => setEdit(null)} onSaved={(p) => { remember(platform); setSaved(p); setEdit(null); setStamp(Date.now()); }} />
        ) : saved ? (
          <>
            <ProfileSummary p={saved} fields={fields} />
            <details className="more">
              <summary>Import again</summary>
              <ImportBox info={info} onDraft={toDraft} />
            </details>
          </>
        ) : (
          <>
            <ImportBox info={info} onDraft={toDraft} />
            <button type="button" className="btn ghost" onClick={() => setEdit({ p: readPlatformProfile({}, platform), draft: false, warnings: [] })} data-testid="profile-manual">
              <PenLine size={16} aria-hidden="true" /> Type it in instead
            </button>
          </>
        )}
      </section>
      {saved && !edit && (
        <>
          <ChecksPanel platform={platform} name={info.name} stamp={stamp} />
          <RewritePanel platform={platform} name={info.name} fields={fields} />
        </>
      )}
    </div>
  );
}

function ProfileSummary({ p, fields }: { p: PlatformProfile; fields: Field[] }) {
  const when = Date.parse(p.updatedAt);
  const extra = fields.filter((f) => !(f.key in KIND_OF) && p.extras[f.key]);
  return (
    <div className="pp-summary">
      {p.headline && <p className="pp-headline">{p.headline}</p>}
      <p className="meta">
        {[p.location, `${p.experience.length} ${p.experience.length === 1 ? "role" : "roles"}`, `${p.skills.length} ${p.skills.length === 1 ? "skill" : "skills"}`,
          p.openToWork === true ? "Open to work" : null,
          Number.isFinite(when) ? `Updated ${new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : null].filter(Boolean).join(" · ")}
      </p>
      {p.about && <p className="pp-about">{p.about}</p>}
      {extra.length > 0 && <dl className="pp-extra">{extra.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{p.extras[f.key]}</dd></div>)}</dl>}
    </div>
  );
}

const PASTED = "pasted-profile.txt";

function ImportBox({ info, onDraft }: { info: PlatformInfo; onDraft: (d: PlatformProfile, warnings: string[]) => void }) {
  const platform = info.id;
  const [st, setSt] = useState<{ s: "idle" | "uploading" | "error"; msg?: string } | { s: "parsing"; id: string }>({ s: "idle" });
  const [paste, setPaste] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function upload(f: File | undefined) {
    if (!f) return;
    if (!(info.pdf ? /\.(pdf|txt|md)$/i : /\.(txt|md)$/i).test(f.name)) { setSt({ s: "error", msg: info.pdf ? "Use the PDF export, or paste the text." : "Use a .txt file, or paste the text." }); return; }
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
      {paste === null && info.steps.length > 0 && <ol className="pp-steps">{info.steps.map((t) => <li key={t}>{t}</li>)}</ol>}
      {paste === null && (
        <label className="dropzone" data-busy={busy || undefined}>
          <input ref={input} type="file" className="sr-only" accept={info.pdf ? ".pdf,.txt,.md,application/pdf,text/plain" : ".txt,.md,text/plain"} data-testid="profile-upload" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          {busy ? <Loader2 size={22} className="spin" aria-hidden="true" /> : <FileUp size={22} aria-hidden="true" />}
          <span className="dz-text"><strong>{busy ? "Reading your profile…" : info.pdf ? `Upload the ${info.name} PDF` : "Upload your .txt file"}</strong><small>{info.pdf ? "PDF" : "Text file"} up to 5 MB. We read the text and don&apos;t keep the file.</small></span>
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
              placeholder={`Paste your ${info.name} profile: everything from the headline down to skills.`} />
          </label>
          <div className="row">
            <button type="submit" className="btn primary" disabled={busy || !paste.trim()} data-testid="profile-paste-submit">{busy ? "Reading…" : "Read my profile"}</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setPaste(null)}>Cancel</button>
          </div>
        </form>
      )}
      <p className={st.s === "error" ? "error" : "meta"} role={st.s === "error" ? "alert" : "status"} aria-live="polite" data-testid="profile-import-status">
        {st.s === "uploading" ? "Uploading…" : st.s === "parsing" ? "Reading your profile. This usually takes under a minute." : st.s === "error" ? st.msg : ""}
      </p>
    </div>
  );
}

const splitList = (t: string) => t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

function ProfileForm({ info, fields, init, draft, warnings, onCancel, onSaved }: {
  info: PlatformInfo; fields: Field[]; init: PlatformProfile; draft: boolean; warnings: string[]; onCancel: () => void; onSaved: (p: PlatformProfile) => void;
}) {
  const [p, setP] = useState(init);
  const [skills, setSkills] = useState(init.skills.join(", "));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (q: Partial<PlatformProfile>) => setP((x) => ({ ...x, ...q }));
  const setExp = (i: number, q: Partial<Exp>) => set({ experience: p.experience.map((e, k) => (k === i ? { ...e, ...q } : e)) });
  const setExtra = (k: string, v: string) => set({ extras: { ...p.extras, [k]: v } });
  // Saved values the registry no longer lists stay editable, so nothing is dropped on save.
  const stray = Object.keys(p.extras).filter((k) => !fields.some((f) => f.key === k));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const extras = Object.fromEntries(Object.entries(p.extras).filter(([, v]) => v.trim()));
    const body = { ...p, extras, skills: splitList(skills), experience: p.experience.filter((x) => x.title || x.company || x.description) };
    const { ok, data } = await send<{ profile?: unknown }>(base(info.id), "PUT", body);
    setBusy(false);
    if (!ok) { setErr(friendlyError(data.error, "Could not save. Try again.")); return; }
    const back = readPlatformProfile(data.profile ?? data, info.id);
    onSaved(hasContent(back) ? back : { ...body, updatedAt: new Date().toISOString() });
  }

  const input = (f: Field) => {
    const val = f.key === "skills" ? skills : f.key in KIND_OF ? s(p[f.key as keyof PlatformProfile]) : p.extras[f.key] ?? "";
    const label = <span>{f.label}{f.required && <small className="pp-req">Required</small>} <Count n={f.kind === "list" ? splitList(val).length : val.length} max={f.max} /></span>;
    switch (f.key in KIND_OF ? f.key : "") {
      case "experience": return (
        <fieldset key={f.key} className="bullets">
          <legend>{f.label}</legend>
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
      );
      case "openToWork": return (
        <label key={f.key} className="field">{label}
          <select value={p.openToWork === null ? "" : String(p.openToWork)} onChange={(e) => set({ openToWork: e.target.value === "" ? null : e.target.value === "true" })}>
            <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
          </select>
        </label>
      );
      case "skills": return <label key={f.key} className="field">{label}<textarea rows={3} value={skills} onChange={(e) => setSkills(e.target.value)} placeholder="Separate with commas" /></label>;
      case "headline": case "about": case "location": {
        const k = f.key as "headline" | "about" | "location";
        return <label key={k} className="field">{label}{f.kind === "long" ? <textarea rows={6} value={p[k]} onChange={(e) => set({ [k]: e.target.value })} /> : <input value={p[k]} onChange={(e) => set({ [k]: e.target.value })} data-testid={`profile-field-${k}`} />}</label>;
      }
      default: {
        const v = p.extras[f.key] ?? "";
        return (
          <label key={f.key} className="field">{label}
            {f.kind === "long" || f.kind === "list" ? <textarea rows={f.kind === "list" ? 3 : 5} value={v} onChange={(e) => setExtra(f.key, e.target.value)} placeholder={f.kind === "list" ? "Separate with commas" : undefined} data-testid={`profile-field-${f.key}`} />
              : f.kind === "bool" ? <select value={v} onChange={(e) => setExtra(f.key, e.target.value)} data-testid={`profile-field-${f.key}`}><option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option></select>
              : <input value={v} onChange={(e) => setExtra(f.key, e.target.value)} data-testid={`profile-field-${f.key}`} />}
          </label>
        );
      }
    }
  };

  return (
    <form className="pp-form" onSubmit={save} data-testid="profile-form">
      {draft && (
        <div className="import-review" role="region" aria-label="Imported profile" data-testid="profile-draft">
          <strong>Check everything before saving</strong>
          <p>We filled this in from your {info.name} profile. Fix anything we read wrong, then save.</p>
          {warnings.length > 0 && <ul>{warnings.slice(0, 6).map((w, i) => <li key={i}>{clean(w)}</li>)}</ul>}
        </div>
      )}
      {fields.map(input)}
      {stray.length > 0 && (
        <fieldset className="bullets">
          <legend>Other fields</legend>
          {stray.map((k) => <label key={k} className="field"><span>{humanize(k)}</span><input value={p.extras[k]} onChange={(e) => setExtra(k, e.target.value)} /></label>)}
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

function Count({ n, max }: { n: number; max?: number }) {
  if (!max) return null;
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

function ChecksPanel({ platform, name, stamp }: { platform: Platform; name: string; stamp: number }) {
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

function RewritePanel({ platform, name, fields }: { platform: Platform; name: string; fields: Field[] }) {
  const goals = useJobGoals();
  const [goalId, setGoalId] = useState("");
  const [hasResume, setHasResume] = useState<boolean | null>(null);
  const [ph, setPh] = useState<{ s: "idle" | "running" } | { s: "failed"; msg: string } | { s: "done"; r: Rewrite }>({ s: "idle" });
  const url = `${base(platform)}/rewrite`;

  // Suggestions only use facts from the resume, so the button waits for one (GET /api/resume: {resume: Resume | null}).
  useEffect(() => {
    fetch("/api/resume").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => setHasResume(!!obj(d).resume), () => setHasResume(true));
  }, []);

  // GET returns the newest run, {status: null} when there is none. On first load a past failure is not shown.
  const poll = useCallback(async (initial: boolean) => {
    const r = await fetch(url).catch(() => null);
    if (!r?.ok) return initial ? "done" : "wait";
    const d = obj(await r.json().catch(() => ({})));
    if (d.status === "queued" || d.status === "running") { setPh({ s: "running" }); return "wait"; }
    const res = d.status === "ready" ? readRewrite(d.result) : null;
    if (res) setPh({ s: "done", r: res });
    else if (!initial) setPh({ s: "failed", msg: friendlyError(d.error, "The suggestions stopped before they finished. Try again.") });
    return "done";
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
      <p className="tailor-promise">Primer only uses facts from your resume and profile; copy the parts you like into {name} yourself.</p>
      {ph.s !== "running" && (
        <div className="pp-start">
          <GoalPick goals={goals} value={goalId} onChange={setGoalId} testid="profile-rewrite-goal" />
          <button type="button" className={ph.s === "done" ? "btn" : "btn primary"} onClick={start} disabled={hasResume !== true}
            aria-describedby={hasResume === false ? `pp-rw-need-${platform}` : undefined} data-testid="profile-rewrite-start">
            <Sparkles size={16} aria-hidden="true" /> {ph.s === "done" ? "Suggest again" : "Suggest improvements"}
          </button>
          {hasResume === false && <p id={`pp-rw-need-${platform}`} className="meta" data-testid="profile-rewrite-need-resume">Add your resume first: suggestions only use facts from it. <Link href="/resume">Add your resume</Link></p>}
        </div>
      )}
      {ph.s === "failed" && <p className="error" role="alert">{ph.msg}</p>}
      {ph.s === "running" && (
        <div className="tailor-running" role="status" data-testid="profile-rewrite-running">
          <p><Loader2 size={18} className="spin" aria-hidden="true" /> Reading your resume and {name} profile, then writing suggestions.</p>
          <div className="bar indeterminate" aria-hidden="true"><i /></div>
          <p className="meta">On a local model this can take a few minutes; you can leave this page.</p>
        </div>
      )}
      {ph.s === "done" && <RewriteView key={JSON.stringify(ph.r).length} platform={platform} fields={fields} r={ph.r} />}
    </section>
  );
}

function RewriteView({ platform, fields, r }: { platform: Platform; fields: Field[]; r: Rewrite }) {
  const max = (k: string) => fields.find((f) => f.key === k)?.max;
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
              <span className="pf-opt-text">{h}<Count n={h.length} max={max("headline")} /></span>
            </label>
          ))}
          <CopyBtn k="headline" text={r.headlines[pick] ?? ""} c={c} label="Copy headline" />
        </fieldset>
      )}
      {r.about && (
        <div className="pp-block">
          <label className="field"><span>About <Count n={about.length} max={max("about")} /></span>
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
      <p className="meta">Nothing here is posted anywhere. <Link href="/resume">Your resume</Link> stays as it is.</p>
    </div>
  );
}

/** Score per platform id, in the given order: null while loading; score null = profile saved but checks unavailable. */
export function usePlatformScores(ids: string[] | null) {
  const [rows, setRows] = useState<{ platform: Platform; has: boolean; score: number | null }[] | null>(null);
  const key = ids?.join(",");
  useEffect(() => {
    if (key === undefined) return;
    let stop = false;
    Promise.all((key ? key.split(",") : []).map(async (p) => {
      const d = await fetch(base(p)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const prof = obj(d).profile;
      if (!prof || !hasContent(readPlatformProfile(prof, p))) return { platform: p, has: false, score: null };
      const c = await fetch(`${base(p)}/checks`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      return { platform: p, has: true, score: c ? readChecks(c).score : null };
    })).then((x) => { if (!stop) setRows(x); });
    return () => { stop = true; };
  }, [key]);
  return rows;
}
