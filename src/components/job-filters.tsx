"use client";

// Filters for job matches. Desktop: one chip row, each chip opening a single popover panel. Phone (<900px): a Filters
// button opening a bottom-sheet <dialog> with the same sections. State is a flat `Filters` object that round-trips
// through the URL query (filtersFrom / filtersQs); Matches owns it and fetches with it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { placeUnder } from "@/components/popover-pos";
import { InfoTip } from "@/components/info-tip";
import type { JobFacets, JobMatchStatus, Seniority, UnknownFacet as Unknown, WorkMode } from "@/lib/types";

type JobType = NonNullable<JobFacets["jobType"]>;
export const WORK_MODES: readonly WorkMode[] = ["remote", "hybrid", "onsite"];
export const SENIORITIES: readonly Seniority[] = ["entry", "mid", "senior", "lead"];
export const JOB_TYPES: readonly JobType[] = ["full_time", "part_time", "contract", "internship"];
const UNKNOWNS: readonly Unknown[] = ["salary", "workMode", "seniority", "years"];
const STATUSES: JobMatchStatus[] = ["new", "saved", "dismissed", "applied"];
type Counts = Record<string, number> | null; // null: the API did not send it, so show no count and disable nothing
/** The results API's summary fields; everything is optional so an older API still renders. */
export type Summary = {
  total: number | null;
  shown: number | null;
  hidden: Record<string, number>;
  facets: { workMode: Counts; seniority: Counts; years: Counts; currency: Counts; salaryRange: Record<string, [number, number]> };
  currency: string;
};

export type Filters = {
  status: JobMatchStatus;
  sort: "match" | "newest";
  q: string;
  salaryMin: string;
  salaryMax: string;
  currency: string; // "" = the API's default; set only once the user picks one
  workMode: WorkMode[];
  seniority: Seniority[];
  yearsMax: string;
  minFit: string;
  postedWithin: string;
  unknown: Unknown[];
};
const CLEARED = { q: "", salaryMin: "", salaryMax: "", currency: "", workMode: [], seniority: [], yearsMax: "", minFit: "", postedWithin: "", unknown: [] } satisfies Partial<Filters>;

const listOf = <T extends string>(all: readonly T[], raw: string | null) =>
  [...new Set((raw ?? "").split(","))].filter((x): x is T => (all as readonly string[]).includes(x));
const intIn = (raw: string | null, max: number) => (/^\d{1,9}$/.test(raw ?? "") && Number(raw) <= max ? String(Number(raw)) : "");
const POSTED = [{ value: "", label: "Any time" }, { value: "1", label: "Past 24 hours" }, { value: "3", label: "Past 3 days" }, { value: "7", label: "Past week" }, { value: "30", label: "Past month" }];
const FITS = [{ value: "", label: "Any fit" }, ...[20, 30, 40, 60].map((n) => ({ value: String(n), label: `${n} or more` }))];

/** Reads filters from a query string, dropping anything invalid. */
export function filtersFrom(qs: string): Filters {
  const p = new URLSearchParams(qs);
  const cur = (p.get("currency") ?? "").toUpperCase();
  const posted = p.get("postedWithin") ?? "";
  return {
    status: STATUSES.find((x) => x === p.get("status")) ?? "new",
    sort: p.get("sort") === "newest" ? "newest" : "match",
    q: (p.get("q") ?? "").slice(0, 100),
    salaryMin: intIn(p.get("salaryMin"), 1e9),
    salaryMax: intIn(p.get("salaryMax"), 1e9),
    currency: /^[A-Z]{3}$/.test(cur) ? cur : "",
    workMode: listOf(WORK_MODES, p.get("workMode")),
    seniority: listOf(SENIORITIES, p.get("seniority")),
    yearsMax: intIn(p.get("yearsMax"), 20),
    minFit: intIn(p.get("minFit"), 100),
    postedWithin: POSTED.some((x) => x.value === posted) ? posted : "",
    unknown: listOf(UNKNOWNS, p.get("unknown")),
  };
}

/** The query string for `f`, leaving out defaults so URLs stay short. Also the results API's query. */
export function filtersQs(f: Filters): string {
  const p = new URLSearchParams();
  if (f.status !== "new") p.set("status", f.status);
  if (f.sort !== "match") p.set("sort", f.sort);
  for (const k of ["q", "salaryMin", "salaryMax", "currency", "yearsMax", "minFit", "postedWithin"] as const) if (f[k].trim()) p.set(k, f[k].trim());
  for (const k of ["workMode", "seniority", "unknown"] as const) if (f[k].length) p.set(k, f[k].join(","));
  return p.toString();
}

export const WORK_LABEL: Record<WorkMode, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site" };
export const SENIORITY_LABEL: Record<Seniority, string> = { entry: "Entry level", mid: "Mid level", senior: "Senior", lead: "Lead" };
export const JOB_TYPE_LABEL: Record<JobType, string> = { full_time: "Full-time", part_time: "Part-time", contract: "Contract", internship: "Internship" };
const UNKNOWN_LABEL: Record<Unknown, string> = { salary: "no salary listed", workMode: "work mode not stated", seniority: "level not stated", years: "experience not stated" };
const HIDDEN_WHY: Record<Unknown, string> = { salary: "don't list a salary", workMode: "don't say where you'd work", seniority: "don't state a level", years: "don't state the experience asked" };

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$", AUD: "A$", SGD: "S$", INR: "₹" };
const sym = (cur: string) => SYMBOL[cur] ?? `${cur} `;
const short = (n: number, cur: string) => {
  const r1 = (x: number) => String(Math.round(x * 10) / 10);
  if (cur === "INR") return n >= 1e7 ? `${r1(n / 1e7)} Cr` : `${r1(n / 1e5)} LPA`; // lakh/crore per annum, how Indian pay is read
  return n >= 1e6 ? `${r1(n / 1e6)}M` : `${Math.round(n / 1e3)}k`;
};
/** "$120k", "₹12 LPA". */
export const money = (n: number, cur: string) => `${sym(cur)}${short(n, cur)}`;
/** "$170k–200k", "₹45–65 LPA". */
export function moneyRange(min: number, max: number, cur: string) {
  if (min === max) return money(min, cur);
  const a = short(min, cur), b = short(max, cur);
  const unit = cur === "INR" && a.endsWith(" LPA") && b.endsWith(" LPA") ? " LPA" : "";
  return `${sym(cur)}${unit ? a.slice(0, -4) : a}–${b}`;
}
function salaryValue(f: Filters, cur: string) {
  const lo = Number(f.salaryMin), hi = Number(f.salaryMax);
  if (f.salaryMin && f.salaryMax) return moneyRange(lo, hi, cur);
  if (f.salaryMin) return `${money(lo, cur)}+`;
  if (f.salaryMax) return `up to ${money(hi, cur)}`;
  return "";
}
const STEPS = [30, 50, 75, 100, 120, 150, 200, 250, 300, 400].map((k) => k * 1e3);
const INR_STEPS = [3, 5, 8, 10, 15, 20, 30, 50, 75, 100].map((l) => l * 1e5);
/** Up to 4 round "N+" presets inside the observed range. */
function presets(range: [number, number] | undefined, cur: string) {
  if (!range) return [];
  const xs = (cur === "INR" ? INR_STEPS : STEPS).filter((v) => v > range[0] && v <= range[1]);
  return xs.length <= 4 ? xs : [0, 1, 2, 3].map((i) => xs[Math.round((i * (xs.length - 1)) / 3)]);
}
const label = (xs: string[], names: Record<string, string>) => (xs.length > 2 ? `${xs.length} picked` : xs.map((x) => names[x]).join(", "));
const yearsCount = (c: Counts, max: string) => (!c ? null : max === "2" ? c["0-2"] ?? 0 : max === "5" ? (c["0-2"] ?? 0) + (c["3-5"] ?? 0) : null);
const jobs = (n: number) => `${n} ${n === 1 ? "job" : "jobs"}`;

/** Fades the scroller's edges that have more content past them (data-fade, styled in CSS). */
function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => { // every render: the content (and so the scroll width) may have changed
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth, x = el.scrollLeft;
      el.dataset.fade = max <= 1 ? "" : x <= 1 ? "end" : x >= max - 1 ? "start" : "both";
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    addEventListener("resize", update);
    return () => { el.removeEventListener("scroll", update); removeEventListener("resize", update); };
  });
  return ref;
}

type Patch = (p: Partial<Filters>) => void;
type Props = { f: Filters; set: Patch; summary: Summary | null; count: number; busy: boolean };

export function JobFilters({ f, set, summary, count, busy }: Props) {
  const chips = useEdgeFade<HTMLDivElement>();
  const sheet = useRef<HTMLDialogElement>(null);
  const sheetH = useId();
  const cur = f.currency || summary?.currency || "USD";
  const fc = summary?.facets;
  const n = summary?.shown ?? count;
  const groups = [salaryValue(f, cur), f.workMode.length, f.seniority.length, f.yearsMax, f.postedWithin, f.minFit].filter(Boolean).length;
  const clear = () => set(CLEARED);
  const close = () => sheet.current?.close();
  const sections = (heading: (t: string) => ReactNode) => ({
    salary: <>{heading("Salary")}<SalaryControls f={f} set={set} summary={summary} cur={cur} /></>,
    workMode: <>{heading("Work mode")}<WorkModeControls f={f} set={set} counts={fc?.workMode ?? null} /></>,
    years: <>{heading("Experience asked")}<YearsControls f={f} set={set} counts={fc?.years ?? null} /></>,
    seniority: <>{heading("Seniority")}<SeniorityControls f={f} set={set} counts={fc?.seniority ?? null} /></>,
    posted: <>{heading("Posted")}<Radios options={POSTED} value={f.postedWithin} onPick={(v) => set({ postedWithin: v })} /></>,
    fit: <>{heading("Minimum fit")}<Radios options={FITS} value={f.minFit} onPick={(v) => set({ minFit: v })} />
      <p className="jf-note">Fit is how well the posting matches your resume, from 0 to 100.</p></>,
  });
  const panel = sections((t) => <PanelHead title={t} />);
  const inSheet = sections((t) => <h3>{t}</h3>);

  return (
    <div className="jf">
      <div className="jf-bar">
        <label className="jf-search">
          <Search size={18} aria-hidden="true" />
          <span className="sr-only">Search title, company or location</span>
          <input type="search" value={f.q} maxLength={100} placeholder="Search jobs" data-testid="job-filter-q"
            onChange={(e) => set({ q: e.target.value })} />
        </label>
        <div className="jf-chips" ref={chips} role="group" aria-label="Filters">
          <Chip label="Salary" value={salaryValue(f, cur)}>{panel.salary}</Chip>
          <Chip label="Work mode" value={label(f.workMode, WORK_LABEL)}>{panel.workMode}</Chip>
          <Chip label="Experience" value={f.yearsMax && `Up to ${f.yearsMax} yrs`}>{panel.years}</Chip>
          <Chip label="Seniority" value={label(f.seniority, SENIORITY_LABEL)}>{panel.seniority}</Chip>
          <Chip label="Posted" value={POSTED.find((x) => x.value === f.postedWithin && x.value)?.label ?? ""}>{panel.posted}</Chip>
          <Chip label="Fit" value={f.minFit && `${f.minFit}+`}>{panel.fit}</Chip>
        </div>
        <button type="button" className="btn jf-open" aria-haspopup="dialog" data-testid="job-filters-open" onClick={() => sheet.current?.showModal()}>
          <SlidersHorizontal size={18} aria-hidden="true" /> Filters{groups > 0 && <span className="jf-badge">{groups}</span>}
        </button>
      </div>

      <ResultsLine f={f} set={set} summary={summary} count={count} busy={busy} />
      <ActivePills f={f} set={set} cur={cur} clear={clear} />

      <dialog ref={sheet} className="jf-sheet" aria-labelledby={sheetH} data-testid="job-filters-sheet"
        onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
        <div className="jf-sheet-head">
          <h2 id={sheetH}>Filters</h2>
          <button type="button" className="icon-btn" aria-label="Close filters" onClick={close}><X size={20} aria-hidden="true" /></button>
        </div>
        <div className="jf-sheet-body">
          <section className="jf-sec">{inSheet.salary}</section>
          <section className="jf-sec">{inSheet.workMode}</section>
          <section className="jf-sec">{inSheet.years}</section>
          <section className="jf-sec">{inSheet.seniority}</section>
          <section className="jf-sec">{inSheet.posted}</section>
          <section className="jf-sec">{inSheet.fit}</section>
          <section className="jf-sec"><h3>Sort</h3>
            <Radios options={[{ value: "match", label: "Best match" }, { value: "newest", label: "Newest" }]} value={f.sort}
              onPick={(v) => set({ sort: v === "newest" ? "newest" : "match" })} />
          </section>
        </div>
        <div className="jf-sheet-foot">
          <button type="button" className="btn primary" data-testid="job-filters-show" onClick={close}>{busy ? "Updating…" : `Show ${jobs(n)}`}</button>
          <button type="button" className="btn ghost" onClick={clear} disabled={!groups && !f.q}>Clear all</button>
        </div>
      </dialog>
    </div>
  );
}

/** A filter chip and its popover panel, placed under the chip on open and kept there while the page scrolls. */
function Chip({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const p = panel.current;
    if (!p) return;
    const place = () => { if (btn.current) placeUnder(btn.current, p); };
    const off = () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); };
    const onToggle = (e: Event) => {
      const on = (e as ToggleEvent).newState === "open";
      setOpen(on);
      off();
      if (!on) return;
      place();
      addEventListener("resize", place);
      addEventListener("scroll", place, true); // capture: the chip row's own sideways scroll moves the chip too
    };
    p.addEventListener("toggle", onToggle);
    return () => { p.removeEventListener("toggle", onToggle); off(); };
  }, []);
  return (
    <>
      <button ref={btn} type="button" className="chip jf-chip" popoverTarget={id} aria-expanded={open} aria-controls={id}
        data-active={value ? "" : undefined} data-testid={`job-filter-${label.toLowerCase().replace(/\s+/g, "-")}`}>
        {label}{value && <span className="jf-chip-val">{value}</span>}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <div ref={panel} id={id} popover="auto" className="menu jf-panel" role="dialog" aria-label={label}>{children}</div>
    </>
  );
}

function PanelHead({ title }: { title: string }) {
  return (
    <div className="jf-panel-head">
      <h3>{title}</h3>
      <button type="button" className="jf-link" onClick={(e) => (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover()}>Done</button>
    </div>
  );
}

function Choice({ type, name, label, count, checked, onChange }: { type: "checkbox" | "radio"; name?: string; label: string; count?: number | null; checked: boolean; onChange: () => void }) {
  const off = count === 0 && !checked;
  return (
    <label className="jf-opt" data-disabled={off || undefined}>
      <input type={type} name={name} checked={checked} disabled={off} onChange={onChange} />
      <span className="jf-opt-label">{label}</span>
      {count != null && <span className="jf-count">{count}</span>}
    </label>
  );
}

function Radios({ options, value, onPick }: { options: { value: string; label: string; count?: number | null }[]; value: string; onPick: (v: string) => void }) {
  const name = useId(); // per instance: the panel and the sheet each render a group
  return <div className="jf-opts" role="radiogroup">{options.map((o) => <Choice key={o.value} type="radio" name={name} label={o.label} count={o.count} checked={value === o.value} onChange={() => onPick(o.value)} />)}</div>;
}

function Multi<T extends string>({ all, names, picked, counts, onChange }: { all: readonly T[]; names: Record<T, string>; picked: T[]; counts: Counts; onChange: (v: T[]) => void }) {
  return (
    <div className="jf-opts">
      {all.map((v) => <Choice key={v} type="checkbox" label={names[v]} count={counts ? counts[v] ?? 0 : null} checked={picked.includes(v)}
        onChange={() => onChange(picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v])} />)}
    </div>
  );
}

/** "Include jobs that don't say (91)": off by default; a filter otherwise drops listings that don't state the value. */
function IncludeUnknown({ f, set, facet, count }: { f: Filters; set: Patch; facet: Unknown; count: number | null | undefined }) {
  const on = f.unknown.includes(facet);
  return (
    <div className="jf-unknown">
      <Choice type="checkbox" label={facet === "salary" ? "Include jobs with no salary listed" : "Include jobs that don't say"} count={count ?? null} checked={on}
        onChange={() => set({ unknown: on ? f.unknown.filter((x) => x !== facet) : [...f.unknown, facet] })} />
    </div>
  );
}

function WorkModeControls({ f, set, counts }: { f: Filters; set: Patch; counts: Counts }) {
  return <><Multi all={WORK_MODES} names={WORK_LABEL} picked={f.workMode} counts={counts} onChange={(v) => set({ workMode: v })} />
    <IncludeUnknown f={f} set={set} facet="workMode" count={counts?.unknown} /></>;
}
function SeniorityControls({ f, set, counts }: { f: Filters; set: Patch; counts: Counts }) {
  return <><Multi all={SENIORITIES} names={SENIORITY_LABEL} picked={f.seniority} counts={counts} onChange={(v) => set({ seniority: v })} />
    <IncludeUnknown f={f} set={set} facet="seniority" count={counts?.unknown} />
    <p className="jf-note">Read from the job title, or from the years of experience asked.</p></>;
}
function YearsControls({ f, set, counts }: { f: Filters; set: Patch; counts: Counts }) {
  const opts = [{ value: "", label: "Any" }, { value: "2", label: "Up to 2 years" }, { value: "5", label: "Up to 5 years" }];
  return <><Radios options={opts.map((o) => ({ ...o, count: yearsCount(counts, o.value) }))} value={f.yearsMax} onPick={(v) => set({ yearsMax: v })} />
    <IncludeUnknown f={f} set={set} facet="years" count={counts?.unknown} />
    <p className="jf-note">The most years of experience the posting asks for.</p></>;
}

function SalaryControls({ f, set, summary, cur }: { f: Filters; set: Patch; summary: Summary | null; cur: string }) {
  const id = useId();
  const byCur = summary?.facets.currency ?? null;
  const currencies = Object.keys(byCur ?? {}).sort((a, b) => (byCur?.[b] ?? 0) - (byCur?.[a] ?? 0));
  if (!currencies.includes(cur)) currencies.unshift(cur);
  const stated = byCur?.[cur] ?? 0;
  const other = Object.entries(byCur ?? {}).reduce((n, [k, v]) => (k === cur ? n : n + v), 0);
  const total = summary?.total;
  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 9);
  return (
    <div className="jf-salary">
      <label className="field"><span>Currency</span>
        <select value={cur} onChange={(e) => set({ currency: e.target.value, salaryMin: "", salaryMax: "" })}>
          {currencies.map((c) => <option key={c} value={c}>{c}{byCur ? ` (${byCur[c] ?? 0})` : ""}</option>)}
        </select>
      </label>
      <div className="jf-range">
        <label className="field"><span>Min <span className="muted">/ year</span></span>
          <input inputMode="numeric" autoComplete="off" value={f.salaryMin} placeholder="Any" aria-describedby={`${id}-n`} data-testid="job-salary-min"
            onChange={(e) => set({ salaryMin: digits(e.target.value) })} />
        </label>
        <span className="jf-dash" aria-hidden="true">–</span>
        <label className="field"><span>Max <span className="muted">/ year</span></span>
          <input inputMode="numeric" autoComplete="off" value={f.salaryMax} placeholder="Any" aria-describedby={`${id}-n`}
            onChange={(e) => set({ salaryMax: digits(e.target.value) })} />
        </label>
      </div>
      {presets(summary?.facets.salaryRange[cur], cur).length > 0 && (
        <div className="jf-presets" role="group" aria-label="Quick minimums">
          {presets(summary?.facets.salaryRange[cur], cur).map((v) => (
            <button key={v} type="button" className="chip jf-preset" aria-pressed={f.salaryMin === String(v) && !f.salaryMax}
              onClick={() => set({ salaryMin: String(v), salaryMax: "" })}>{money(v, cur)}+</button>
          ))}
        </div>
      )}
      <IncludeUnknown f={f} set={set} facet="salary" count={summary?.hidden.salary || null} />
      <p className="jf-note" id={`${id}-n`}>
        {byCur && total != null ? `Only ${stated} of ${jobs(total)} state a salary in ${cur}.${other ? ` ${other} more state it in another currency.` : ""}` : "Yearly pay. Hourly and monthly pay is converted to a year."}
      </p>
    </div>
  );
}

function ResultsLine({ f, set, summary, count, busy }: Props) {
  const shown = summary?.shown ?? count;
  const total = summary?.total;
  const salaryOn = !!(f.salaryMin || f.salaryMax);
  const active: Record<Unknown, boolean> = { salary: salaryOn, workMode: f.workMode.length > 0, seniority: f.seniority.length > 0, years: !!f.yearsMax };
  const hidden = UNKNOWNS.filter((k) => active[k] && !f.unknown.includes(k) && (summary?.hidden[k] ?? 0) > 0);
  const otherCur = salaryOn ? summary?.hidden.otherCurrency ?? 0 : 0;
  return (
    <div className="jf-summary" data-testid="job-filter-summary">
      <div className="jf-summary-text">
        <p><span aria-live="polite"><strong>Showing {shown}{total != null ? ` of ${jobs(total)}` : shown === 1 ? " job" : " jobs"}</strong>
          <span className="muted">{f.sort === "newest" ? ", newest first" : ", best fit first"}</span>
          {shown > count && count >= 300 ? <span className="muted"> · best {count} listed</span> : null}
          {busy && <span className="muted"> · updating…</span>}</span>
          <InfoTip tip="jobs.fit" label="Fit score" /></p>
        {(hidden.length > 0 || otherCur > 0 || salaryOn) && (
          <p className="jf-hidden">
            {[...hidden.map((k) => `${summary?.hidden[k]} hidden because they ${HIDDEN_WHY[k]}`), ...(otherCur ? [`${otherCur} list pay in another currency`] : [])].join("; ")}
            {hidden.length > 0 && <> · <button type="button" className="jf-link" data-testid="job-include-unknown" onClick={() => set({ unknown: [...new Set([...f.unknown, ...hidden])] })}>Include them</button></>}
            {salaryOn && <InfoTip tip="jobs.salary" label="Salary filter" />}
          </p>
        )}
      </div>
      <label className="jf-sort"><span className="meta">Sort</span>
        <select value={f.sort} data-testid="job-sort" onChange={(e) => set({ sort: e.target.value === "newest" ? "newest" : "match" })}>
          <option value="match">Best match</option><option value="newest">Newest</option>
        </select>
      </label>
    </div>
  );
}

function ActivePills({ f, set, cur, clear }: { f: Filters; set: Patch; cur: string; clear: () => void }) {
  const row = useEdgeFade<HTMLUListElement>();
  const pills: { key: string; label: string; off: Partial<Filters> }[] = [
    ...(f.q.trim() ? [{ key: "q", label: `“${f.q.trim()}”`, off: { q: "" } }] : []),
    ...(salaryValue(f, cur) ? [{ key: "salary", label: `Salary ${salaryValue(f, cur)}`, off: { salaryMin: "", salaryMax: "" } }] : []),
    ...f.workMode.map((v) => ({ key: `w-${v}`, label: WORK_LABEL[v], off: { workMode: f.workMode.filter((x) => x !== v) } })),
    ...(f.yearsMax ? [{ key: "years", label: `Up to ${f.yearsMax} yrs experience`, off: { yearsMax: "" } }] : []),
    ...f.seniority.map((v) => ({ key: `s-${v}`, label: SENIORITY_LABEL[v], off: { seniority: f.seniority.filter((x) => x !== v) } })),
    ...(f.postedWithin ? [{ key: "posted", label: POSTED.find((x) => x.value === f.postedWithin)?.label ?? "", off: { postedWithin: "" } }] : []),
    ...(f.minFit ? [{ key: "fit", label: `Fit ${f.minFit}+`, off: { minFit: "" } }] : []),
    ...f.unknown.map((v) => ({ key: `u-${v}`, label: `Incl. ${UNKNOWN_LABEL[v]}`, off: { unknown: f.unknown.filter((x) => x !== v) } })),
  ];
  if (!pills.length) return null;
  return (
    <div className="jf-active">
      <ul className="jf-pills" ref={row} aria-label="Active filters">
        {pills.map((p) => (
          <li key={p.key}><button type="button" className="jf-pill" aria-label={`Remove filter: ${p.label}`} onClick={() => set(p.off)}>
            {p.label}<X size={14} aria-hidden="true" /></button></li>
        ))}
      </ul>
      <button type="button" className="jf-link jf-clear" data-testid="job-filters-clear" onClick={clear}>Clear all</button>
    </div>
  );
}
