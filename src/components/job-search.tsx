"use client";

// Job search UI: saved searches across many sources, and the ranked matches they produce. The API is owned by
// another module, so everything it returns is coerced before rendering.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ExternalLink, Loader2, Play, Plus, Trash2, X } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { ProgressRing } from "@/components/progress-ring";
import { FindOpenings } from "@/components/find-openings";
import { getMe } from "@/components/account-menu";
import { httpHref } from "@/lib/safe-url";
import { InfoTip } from "@/components/info-tip";
import { JOB_TYPES, JOB_TYPE_LABEL, JobFilters, SENIORITIES, SENIORITY_LABEL, WORK_LABEL, WORK_MODES, filtersFrom, filtersQs, moneyRange, type Filters, type Summary } from "@/components/job-filters";

import type { JobFacets, JobMatch, JobMatchStatus, JobSearch, JobSourceInfo } from "@/lib/types";

type Ats = JobSearch["companies"][number]["ats"];
type MatchStatus = JobMatchStatus;
type JobSource = JobSourceInfo;

const s = (x: unknown) => (typeof x === "string" ? x : "");
const sn = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
const strs = (x: unknown, max = 8) => (Array.isArray(x) ? x.filter((e): e is string => typeof e === "string" && !!e.trim()).slice(0, max) : []);
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const list = (x: unknown) => (Array.isArray(x) ? x.map(obj) : []);
const ATS: Ats[] = ["greenhouse", "lever", "ashby"];
const STATUS: MatchStatus[] = ["new", "saved", "dismissed", "applied"];

const readSource = (o: Record<string, unknown>): JobSource | null => !s(o.id) ? null : {
  id: s(o.id), label: s(o.label) || s(o.id), kind: o.kind === "ats" || o.kind === "scraper" ? o.kind : "api",
  enabled: o.enabled === true, needsKey: o.needsKey === true, ownerOnly: o.ownerOnly === true, note: s(o.note),
};
export const readSearch = (o: Record<string, unknown>): JobSearch | null => !s(o.id) ? null : {
  id: s(o.id), query: s(o.query), location: sn(o.location), remote: o.remote === true, sources: strs(o.sources, 40),
  companies: list(o.companies).filter((c) => ATS.includes(c.ats as Ats) && s(c.slug)).map((c) => ({ ats: c.ats as Ats, slug: s(c.slug) })),
  daily: o.daily === true, lastRunAt: sn(o.lastRunAt), newCount: typeof o.newCount === "number" ? Math.max(0, o.newCount) : 0,
};
type Match = Omit<JobMatch, "facets"> & { facets: JobFacets | null }; // null: an older API without facets
const oneOf = <T extends string>(all: readonly T[], x: unknown) => (all as readonly unknown[]).includes(x) ? (x as T) : null;
const count = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.round(x)) : null);
const counts = (x: unknown) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x).flatMap(([k, v]) => (count(v) === null ? [] : [[k, count(v) as number]]))) : null);
const readFacets = (x: unknown): JobFacets | null => {
  if (!x || typeof x !== "object") return null;
  const o = obj(x), pay = obj(o.salary);
  return {
    salary: typeof pay.min === "number" && typeof pay.max === "number" && /^[A-Z]{3}$/.test(s(pay.currency)) ? { min: pay.min, max: pay.max, currency: s(pay.currency) } : null,
    workMode: oneOf(WORK_MODES, o.workMode), seniority: oneOf(SENIORITIES, o.seniority), jobType: oneOf(JOB_TYPES, o.jobType),
    yearsAsked: typeof o.yearsAsked === "number" ? o.yearsAsked : null,
  };
};
const readResults = (x: unknown): { matches: Match[]; running: boolean; undated: number; summary: Summary } => {
  const o = obj(x), fc = obj(o.facets);
  const range = (v: unknown): [number, number] | null => (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number" ? [v[0], v[1]] : null);
  return {
    matches: list(o.matches).map(readMatch).filter((m): m is Match => !!m), running: o.running === true, undated: count(o.undated) ?? 0,
    summary: {
      total: count(o.total), shown: count(o.shown), hidden: counts(o.hidden) ?? {}, currency: /^[A-Z]{3}$/.test(s(o.currency)) ? s(o.currency) : "",
      facets: {
        workMode: counts(fc.workMode), seniority: counts(fc.seniority), years: counts(fc.years), currency: counts(fc.currency),
        salaryRange: Object.fromEntries(Object.entries(obj(fc.salaryRange)).flatMap(([k, v]) => (range(v) ? [[k, range(v) as [number, number]]] : []))),
      },
    },
  };
};
const readMatch = (o: Record<string, unknown>): Match | null => {
  const l = obj(o.listing);
  const url = httpHref(s(l.url));
  if (!s(l.id) || !s(l.title) || !url) return null;
  return {
    listing: { id: s(l.id), source: s(l.source), title: s(l.title), company: s(l.company), location: sn(l.location), remote: typeof l.remote === "boolean" ? l.remote : null, salary: sn(l.salary), url, description: s(l.description), postedAt: sn(l.postedAt) },
    score: Math.round(Math.min(100, Math.max(0, typeof o.score === "number" ? o.score : 0))),
    reasons: strs(o.reasons, 3), missing: strs(o.missing, 6),
    status: STATUS.includes(o.status as MatchStatus) ? (o.status as MatchStatus) : "new", applicationId: sn(o.applicationId),
    facets: readFacets(o.facets),
  };
};

const lastRun = (iso: string | null) => (iso ? `last run ${ago(iso)}` : "not run yet");
export const ago = (iso: string | null) => {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  const d = Math.floor((Date.now() - t) / 86400000);
  if (d <= 0) { const h = Math.floor((Date.now() - t) / 3600000); return h <= 0 ? "just now" : `${h}h ago`; }
  return d === 1 ? "yesterday" : d < 30 ? `${d} days ago` : new Date(t).toLocaleDateString();
};
const limitMsg = (status: number, raw: unknown, fallback: string) =>
  friendlyError(raw, status === 429 ? "You have reached today's limit. Try again tomorrow." : fallback);

/** Saves (or reuses) a search for `query` with default sources and starts a run. Returns its id, or a plain error message. */
export async function startSearch(query: string): Promise<{ id: string } | { error: string }> {
  const r = await send<{ search?: unknown }>("/api/job-searches", "POST", { query: query.trim().slice(0, 120) }); // an existing search is reused as is
  const id = s(obj(r.data.search).id);
  if (!r.ok || !id) return { error: limitMsg(r.status, r.data.error, "Could not start a search for this role.") };
  const ran = await send(`/api/job-searches/${id}/run`, "POST", {});
  return ran.ok ? { id } : { error: limitMsg(ran.status, ran.data.error, "Could not start the search.") };
}

function sourceWhy(src: JobSource, owner: boolean) {
  if (src.ownerOnly) return "Owner only";
  if (src.needsKey) return owner ? "Needs an API key" : "Not set up";
  if (!src.enabled) return "Off";
  return "";
}

type Draft = { id: string | null; query: string; location: string; remote: boolean; sources: string[]; companies: { ats: Ats; slug: string }[]; daily: boolean };
const blank = (sources: JobSource[]): Draft => ({ id: null, query: "", location: "", remote: false, sources: sources.filter((x) => x.enabled && x.kind !== "scraper").map((x) => x.id), companies: [], daily: false });

export function SearchSetup({ initialQuery, onRan, onOpen }: { initialQuery: string; onRan: (id: string, notice?: string) => void; onOpen: (id: string) => void }) {
  const [sources, setSources] = useState<JobSource[] | null>(null);
  const [searches, setSearches] = useState<JobSearch[] | null>(null);
  const [d, setD] = useState<Draft>({ ...blank([]), query: initialQuery });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [loadErr, setLoadErr] = useState(false);
  const [owner, setOwner] = useState(false);
  const formId = useId();
  useEffect(() => { getMe().then((me) => setOwner(me?.role === "owner")); }, []);

  const load = useCallback(() => {
    setLoadErr(false);
    fetch("/api/job-sources").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: { sources?: unknown }) => {
        const src = list(x.sources).map(readSource).filter((v): v is JobSource => !!v);
        setSources(src);
        setD((cur) => (cur.sources.length || cur.id ? cur : { ...cur, sources: blank(src).sources }));
      })
      .catch(() => { setSources([]); setLoadErr(true); });
    fetch("/api/job-searches").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: { searches?: unknown }) => setSearches(list(x.searches).map(readSearch).filter((v): v is JobSearch => !!v)))
      .catch(() => { setSearches([]); setLoadErr(true); });
  }, []);
  useEffect(load, [load]);

  const set = (p: Partial<Draft>) => { setD((cur) => ({ ...cur, ...p })); };
  const toggleSource = (id: string) => set({ sources: d.sources.includes(id) ? d.sources.filter((x) => x !== id) : [...d.sources, id] });

  async function save(run: boolean) {
    if (!d.query.trim()) { setMsg("Type what you are looking for, like a role or skill."); return; }
    const companies = d.companies.map((c) => ({ ats: c.ats, slug: c.slug.trim().toLowerCase() })).filter((c) => c.slug);
    if (!d.sources.length && !companies.length) { setMsg("Pick at least one source or add a company board."); return; }
    setBusy(true); setMsg("");
    const body = { query: d.query.trim(), location: d.location.trim() || null, remote: d.remote, sources: d.sources, companies, daily: d.daily };
    const r = d.id ? await send<{ search?: unknown; id?: string; existing?: boolean }>(`/api/job-searches/${d.id}`, "PATCH", body)
      : await send<{ search?: unknown; id?: string; existing?: boolean }>("/api/job-searches", "POST", body);
    const existing = r.data.existing === true;
    const id = d.id ?? (s(obj(r.data.search).id) || s(r.data.id));
    if (!r.ok || !id) { setBusy(false); setMsg(limitMsg(r.status, r.data.error, "Could not save this search.")); return; }
    if (run) {
      const ran = await send(`/api/job-searches/${id}/run`, "POST", {});
      setBusy(false);
      if (!ran.ok) { setMsg(limitMsg(ran.status, ran.data.error, "Saved, but could not start the search.")); load(); return; }
      onRan(id, existing ? "You already have this search. Running it again." : undefined);
      return;
    }
    setBusy(false);
    if (existing) { setMsg("You already have this search, so nothing new was saved. Use Edit on it below to change it."); return; }
    setD({ ...blank(sources ?? []), query: "" });
    load();
  }

  async function runSaved(id: string) {
    const ran = await send(`/api/job-searches/${id}/run`, "POST", {});
    if (!ran.ok) { setMsg(limitMsg(ran.status, ran.data.error, "Could not start the search.")); return; }
    onRan(id);
  }
  async function remove(id: string) {
    const r = await send(`/api/job-searches/${id}`, "DELETE");
    if (r.ok) setSearches((xs) => xs?.filter((x) => x.id !== id) ?? xs);
    else setMsg(friendlyError(r.data.error, "Could not delete that search."));
  }
  const edit = (x: JobSearch) => {
    setD({ id: x.id, query: x.query, location: x.location ?? "", remote: x.remote, sources: x.sources, companies: x.companies, daily: x.daily });
    requestAnimationFrame(() => document.getElementById(formId)?.scrollIntoView({ block: "start" }));
  };

  const scrapers = (sources ?? []).filter((x) => x.kind === "scraper");
  return (
    <div className="js-wrap">
      <form id={formId} className="panel js-form" onSubmit={(e) => { e.preventDefault(); save(true); }} aria-label={d.id ? "Edit search" : "New search"}>
        <h2>{d.id ? "Edit search" : "New search"}</h2>
        <div className="grid-2">
          <label className="field"><span>What are you looking for?</span>
            <input value={d.query} maxLength={160} placeholder="Frontend engineer, React" data-testid="job-search-query" onChange={(e) => set({ query: e.target.value })} />
          </label>
          <label className="field"><span>Location <span className="muted">(optional)</span></span>
            <input value={d.location} maxLength={80} placeholder="Bengaluru" onChange={(e) => set({ location: e.target.value })} />
          </label>
        </div>
        <label className="js-check"><input type="checkbox" checked={d.remote} onChange={(e) => set({ remote: e.target.checked })} /> Remote only</label>

        <fieldset className="js-fieldset">
          <legend>Sources <InfoTip tip="jobs.sources" label="Sources" /></legend>
          {sources === null ? <div className="skeleton js-chip-skel" aria-busy="true" /> : sources.length === 0 ? (
            <p className="muted">{loadErr ? "Could not load the source list." : "No sources are set up yet."}</p>
          ) : (
            <ul className="js-chips">
              {sources.map((src) => {
                const why = sourceWhy(src, owner);
                const on = d.sources.includes(src.id);
                return (
                  <li key={src.id}>
                    <button type="button" className="chip js-chip" aria-pressed={!why && on} aria-disabled={!!why || undefined} data-testid="job-source-chip"
                      onClick={() => { if (!why) toggleSource(src.id); }}>
                      {!why && on && <Check size={14} aria-hidden="true" />}
                      {src.label}
                      {why && <span className="js-why">{why}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {owner && scrapers.map((src) => (
            <p key={src.id} className="js-note" data-testid="job-source-note">
              <strong>{src.label}:</strong> {src.note || "Their terms forbid scraping, and it can get your IP blocked."}
            </p>
          ))}
        </fieldset>

        <fieldset className="js-fieldset">
          <legend>Company boards <span className="muted">(optional)</span> <InfoTip tip="jobs.companyBoards" label="Company boards" /></legend>
          <p className="meta">The slug is the last part of the company&apos;s careers link, like <code>stripe</code> in boards.greenhouse.io/stripe or jobs.lever.co/stripe.</p>
          {d.companies.map((c, i) => (
            <div className="js-company" key={i}>
              <select aria-label={`Board ${i + 1} system`} value={c.ats} onChange={(e) => set({ companies: d.companies.map((x, k) => (k === i ? { ...x, ats: e.target.value as Ats } : x)) })}>
                <option value="greenhouse">Greenhouse</option><option value="lever">Lever</option><option value="ashby">Ashby</option>
              </select>
              <input aria-label={`Board ${i + 1} slug`} value={c.slug} maxLength={80} placeholder="stripe" autoCapitalize="off" spellCheck={false}
                onChange={(e) => set({ companies: d.companies.map((x, k) => (k === i ? { ...x, slug: e.target.value } : x)) })} />
              <button type="button" className="icon-btn" aria-label={`Remove board ${i + 1}`} onClick={() => set({ companies: d.companies.filter((_, k) => k !== i) })}><X size={18} aria-hidden="true" /></button>
            </div>
          ))}
          {d.companies.length < 20 && (
            <button type="button" className="btn ghost js-add" onClick={() => set({ companies: [...d.companies, { ats: "greenhouse", slug: "" }] })}><Plus size={16} aria-hidden="true" /> Add a company board</button>
          )}
        </fieldset>

        <div className="js-check-row">{/* the tip sits outside the label so tapping it never toggles the box */}
          <label className="js-check"><input type="checkbox" checked={d.daily} onChange={(e) => set({ daily: e.target.checked })} /> Run daily and flag new matches</label>
          <InfoTip tip="jobs.daily" label="Daily search" />
        </div>
        {msg && <p className="error" role="alert">{msg}</p>}
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy} data-testid="job-search-run">
            {busy ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Starting…</> : <><Play size={16} aria-hidden="true" /> Run now</>}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => save(false)}>Save without running</button>
          {d.id && <button type="button" className="btn ghost" onClick={() => { setD(blank(sources ?? [])); }}>Cancel edit</button>}
        </div>
      </form>

      <section className="panel js-saved" aria-labelledby={`${formId}-saved`}>
        <h2 id={`${formId}-saved`}>Saved searches</h2>
        {searches === null ? <div className="skeleton list-skel" aria-busy="true" /> : searches.length === 0 ? (
          <p className="muted">No saved searches yet. Run one and it is kept here.</p>
        ) : (
          <ul>
            {searches.map((x) => (
              <li key={x.id} className="js-saved-item" data-testid="job-search-item">
                <button type="button" className="js-saved-open" onClick={() => onOpen(x.id)}>
                  <strong>{x.query}</strong>
                  <span className="meta">{[x.location, x.remote ? "Remote" : null, x.daily ? "Daily" : null].filter(Boolean).join(" · ") || "Any location"} · {lastRun(x.lastRunAt)}</span>
                </button>
                {x.newCount > 0 && <span className="pill js-new" aria-label={`${x.newCount} new matches`}>{x.newCount} new</span>}
                <button type="button" className="icon-btn" aria-label={`Run ${x.query} now`} onClick={() => runSaved(x.id)}><Play size={18} aria-hidden="true" /></button>
                <button type="button" className="btn ghost js-edit" onClick={() => edit(x)}>Edit</button>
                <button type="button" className="icon-btn danger" aria-label={`Delete search ${x.query}`} onClick={() => remove(x.id)}><Trash2 size={18} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const SLOW_MS = 90_000;

/** Matches for one search. Filters come from and go back to the page URL (`initialQuery` / `onQuery`). */
export function Matches({ searchId, notice, fallbackRole, initialQuery, onQuery, onPick, onSaved }: { searchId: string | null; notice?: string; fallbackRole: string; initialQuery: string; onQuery: (qs: string) => void; onPick: (id: string) => void; onSaved: () => void }) {
  const [searches, setSearches] = useState<JobSearch[] | null>(null);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [f, setF] = useState<Filters>(() => filtersFrom(initialQuery));
  const set = useCallback((p: Partial<Filters>) => setF((cur) => ({ ...cur, ...p })), []);
  const [data, setData] = useState<{ matches: Match[]; running: boolean; undated: number; summary: Summary } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const [msg, setMsg] = useState("");
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);
  const id = searchId ?? searches?.[0]?.id ?? null;

  // Typed fields (search, salary) wait 300ms after the last keystroke; clicks apply at once.
  const typed = JSON.stringify([f.q, f.salaryMin, f.salaryMax]);
  const [settled, setSettled] = useState(typed);
  useEffect(() => { const t = setTimeout(() => setSettled(typed), 300); return () => clearTimeout(t); }, [typed]);
  const [q, salaryMin, salaryMax] = JSON.parse(settled) as string[];
  const qs = filtersQs({ ...f, q, salaryMin, salaryMax });
  useEffect(() => { onQuery(qs); }, [qs, onQuery]);

  const loadSearches = useCallback(() => {
    fetch("/api/job-searches").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((x: { searches?: unknown }) => setSearches(list(x.searches).map(readSearch).filter((v): v is JobSearch => !!v))).catch(() => setSearches((cur) => cur ?? []));
  }, []);
  useEffect(() => {
    loadSearches();
    fetch("/api/job-sources").then((r) => (r.ok ? r.json() : null))
      .then((x: { sources?: unknown } | null) => setSources(Object.fromEntries(list(x?.sources).map((o) => [s(o.id), s(o.label)])))).catch(() => {});
  }, [loadSearches]);

  useEffect(() => { setData(null); }, [id]); // another search: drop the old list; a filter change keeps it visible while refetching
  useEffect(() => {
    if (!id) return;
    // Keep polling while a run is active; after SLOW_MS say so plainly (no worker, or slow sources) but keep waiting.
    // Only the newest request's answer is applied (seq), so a slow older response never overwrites newer filters.
    let stop = false, wasRunning = false, t: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    setFailed(false); setSlow(false); setBusy(true);
    const p = new URLSearchParams(qs);
    if (!p.has("status")) p.set("status", "new");
    if (!p.has("sort")) p.set("sort", "match");
    const tick = () => {
      const n = ++seq.current;
      fetch(`/api/job-searches/${id}/results?${p}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((x: unknown) => {
          if (stop || n !== seq.current) return;
          const next = readResults(x);
          setData(next); setBusy(false);
          setSlow(next.running && Date.now() - started > SLOW_MS);
          if (wasRunning && !next.running) loadSearches();
          wasRunning = next.running;
          if (next.running) t = setTimeout(tick, 3000);
        })
        .catch(() => { if (!stop && n === seq.current) { setFailed(true); setBusy(false); } });
    };
    tick();
    return () => { stop = true; clearTimeout(t); };
  }, [id, qs, nonce, loadSearches]);

  async function act(m: Match, next: MatchStatus) {
    setMsg("");
    const r = await send<{ applicationId?: string }>(`/api/job-matches/${m.listing.id}`, "PATCH", { status: next });
    if (!r.ok) { setMsg(limitMsg(r.status, r.data.error, next === "saved" ? "Could not save that job." : "Could not update that job.")); return; }
    setData((cur) => cur && { ...cur, matches: cur.matches.map((x) => (x.listing.id === m.listing.id ? { ...x, status: next, applicationId: sn(r.data.applicationId) ?? x.applicationId } : x)) });
    if (next === "saved") onSaved();
  }

  if (searches && searches.length === 0 && !searchId) return <p className="panel muted">No searches yet. Set one up in Search and run it; matches show up here.</p>;
  const current = searches?.find((x) => x.id === id);
  const otherSitesRole = current?.query || fallbackRole;
  const filtered = !!data && (data.summary.total ?? 0) > 0 && qs.replace(/(^|&)(status|sort)=[^&]*/g, "") !== "";
  return (
    <div className="js-matches">
      <div className="js-filters">
        {searches && searches.length > 1 && (
          <label className="field"><span>Search</span>
            <select value={id ?? ""} onChange={(e) => onPick(e.target.value)}>
              {searches.map((x) => <option key={x.id} value={x.id}>{x.query}{x.newCount ? ` (${x.newCount} new)` : ""}</option>)}
            </select>
          </label>
        )}
        <div className="status-tabs" role="group" aria-label="Show matches">
          {STATUS.map((v) => <button key={v} type="button" aria-pressed={f.status === v} onClick={() => set({ status: v })}>{v[0].toUpperCase() + v.slice(1)}</button>)}
        </div>
      </div>
      <JobFilters f={f} set={set} summary={data?.summary ?? null} count={data?.matches.length ?? 0} busy={busy && !!data} />
      {current && <p className="meta">{current.query}{current.location ? ` in ${current.location}` : ""}{data?.running ? "" : ` · ${lastRun(current.lastRunAt)}`}</p>}
      {notice && <p className="meta" role="status" data-testid="job-search-notice">{notice}</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
      {!!data?.undated && <p className="meta" data-testid="job-undated">{data.undated === 1 ? "1 listing without a date is hidden." : `${data.undated} listings without a date are hidden.`}</p>}
      {data?.running && (
        <p className="js-running" role="status" data-testid="job-search-running"><Loader2 size={16} className="spin" aria-hidden="true" />
          {slow ? " This is taking longer than usual. Results appear here when the search finishes; you can leave this page." : " Searching sources and scoring fit. Matches appear as they are scored."}</p>
      )}
      {failed ? (
        <div className="error-box" role="alert"><p>Could not load matches.</p><button className="btn" onClick={() => setNonce((n) => n + 1)}>Retry</button></div>
      ) : !data ? <div className="skeleton list-skel" aria-busy="true" /> : data.matches.length === 0 && !data.running ? (
        filtered ? (
          <div className="jf-empty"><p className="muted">No {f.status} matches fit these filters.</p>
            <button type="button" className="btn" onClick={() => set(filtersFrom(`status=${f.status}&sort=${f.sort}`))}>Clear all filters</button></div>
        ) : <p className="muted">No {f.status} matches.</p>
      ) : (
        <ul className="js-cards" aria-busy={busy || undefined}>
          {data.matches.map((m) => <MatchCard key={m.listing.id} m={m} sourceLabel={sources[m.listing.source] || m.listing.source} onAct={(v) => act(m, v)} />)}
        </ul>
      )}
      {otherSitesRole && <FindOpenings key={current?.id ?? otherSitesRole} initialRole={otherSitesRole} initialLocation={current?.location ?? ""} />}
    </div>
  );
}

function MatchCard({ m, sourceLabel, onAct }: { m: Match; sourceLabel: string; onAct: (s: MatchStatus) => void }) {
  const l = m.listing, fx = m.facets;
  const where = [l.location, l.remote && !fx?.workMode ? "Remote" : null].filter(Boolean).join(" · ");
  const tags = [
    fx?.salary && { k: "salary", t: `${moneyRange(fx.salary.min, fx.salary.max, fx.salary.currency)} / yr` },
    fx?.workMode && { k: "mode", t: WORK_LABEL[fx.workMode] },
    fx?.seniority && { k: "level", t: SENIORITY_LABEL[fx.seniority] },
    fx?.jobType && { k: "type", t: JOB_TYPE_LABEL[fx.jobType] },
  ].filter((x): x is { k: string; t: string } => !!x);
  return (
    <li className="job-card js-card" data-testid="job-match-card" data-status={m.status}>
      <div className="js-card-top">
        <ProgressRing value={m.score / 100} size={60} label="Recruiter search match" />
        <div className="job-card-title">
          <strong>{l.title}</strong>
          <span>{l.company}{where && ` · ${where}`}</span>
          {tags.length > 0 && <ul className="jf-tags" aria-label="At a glance">{tags.map((x) => <li key={x.k} className="pill" data-kind={x.k}>{x.t}</li>)}</ul>}
          <span className="meta">{[fx?.salary ? null : l.salary, l.postedAt ? `Posted ${ago(l.postedAt)}` : null].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      {m.reasons.length > 0 && <ul className="js-reasons">{m.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      {m.missing.length > 0 && <p className="js-missing"><span className="meta">Missing:</span> {m.missing.map((x) => <span key={x} className="pill">{x}</span>)}</p>}
      <p className="meta">via <a href={l.url} target="_blank" rel="noopener noreferrer">{sourceLabel}<span className="sr-only"> (opens in a new tab)</span></a></p>
      <div className="job-actions">
        {m.status === "saved" || m.status === "applied" ? (
          <span className="pill" data-state="succeeded">{m.status === "applied" ? "Applied" : "In your tracker"}</span>
        ) : (
          <button type="button" className="btn primary" data-testid="job-match-save" onClick={() => onAct("saved")}><Check size={16} aria-hidden="true" /> Save</button>
        )}
        {m.status === "new" && <button type="button" className="btn ghost" data-testid="job-match-dismiss" onClick={() => onAct("dismissed")}><X size={16} aria-hidden="true" /> Dismiss</button>}
        <a className="btn ghost" href={l.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" /> Open posting<span className="sr-only"> (opens in a new tab)</span></a>
      </div>
    </li>
  );
}
