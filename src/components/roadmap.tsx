"use client";

// 'Your plan to get hired': GET /api/roadmap as a week-by-week timeline (weeks are nodes on one vertical line).
// Target date and weekly hours live on the profile (PUT /api/profile). Both APIs belong to the backend module.
import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { CalendarCheck, Flag, Loader2, Printer } from "lucide-react";
import { send } from "@/components/careers";
import { clean } from "@/components/text";
import { friendlyError, plural } from "@/components/format";
import { when } from "@/components/dashboard";
import { mockHref } from "@/components/mock-interview";

type Item = { label: string; href: string | null };
interface Week { n: number; focus: string; learn: Item[]; practice: Item[]; apply: Item[]; milestone: string }
interface Roadmap { weeks: Week[]; targetDate: string; assumptions: string[] }

const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const DAY = 864e5;

// Free-text practice items point at the page where that practice happens. Only same-site paths are trusted.
function practiceHref(label: string, goalId?: string): string | null {
  if (/\b(test|quiz|assessment|aptitude)\b/i.test(label)) return goalId ? `/goals/${goalId}/test` : null;
  if (/\b(mock|interview)\b/i.test(label)) return mockHref({ goalId });
  if (/\bstor(y|ies)\b|\bSTAR\b|behaviou?ral/i.test(label)) return "/stories";
  if (/linkedin|naukri|github|portfolio|profile/i.test(label)) return "/profiles";
  return null;
}
const items = (x: unknown, link?: (l: string) => string | null): Item[] =>
  (Array.isArray(x) ? x : []).map((v) => {
    let label = clean(s(v) || s(obj(v).label) || s(obj(v).title));
    // The API appends in-app paths as a trailing "(/stories)" or "(/resume, /profiles)": link the first, drop the rest.
    const tail = label.match(/\s*\((\/[^\s,()]*)(?:,\s*\/[^\s,()]*)*\)$/);
    if (tail) label = label.slice(0, tail.index);
    const href = tail?.[1] ?? s(obj(v).href);
    return { label, href: href.startsWith("/") && !href.startsWith("//") ? href : link ? link(label) : null };
  }).filter((i) => i.label);

export function readRoadmap(v: unknown, goalId?: string): Roadmap | null {
  const o = obj(v);
  const weeks = (Array.isArray(o.weeks) ? o.weeks.map(obj) : []).map((w, i) => ({
    n: typeof w.n === "number" ? w.n : i + 1, focus: clean(s(w.focus)), milestone: clean(s(w.milestone)),
    learn: items(w.learn), practice: items(w.practice, (l) => practiceHref(l, goalId)), apply: items(w.apply),
  })).filter((w) => w.focus || w.learn.length || w.practice.length || w.apply.length);
  if (!weeks.length) return null;
  return { weeks, targetDate: s(o.targetDate), assumptions: (Array.isArray(o.assumptions) ? o.assumptions : []).map((a) => clean(s(a))).filter(Boolean) };
}

/** Weeks from now until `iso` (at least 1), or null without a valid date. */
export const weeksUntil = (iso: string, now = Date.now()) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.min(52, Math.max(1, Math.ceil((t - now) / (7 * DAY))));
};
/** Which plan week today falls in: the plan ends at targetDate, so count back from it. */
export const currentWeek = (r: Roadmap, now = Date.now()) => {
  const left = weeksUntil(r.targetDate, now);
  return left === null ? r.weeks[0].n : r.weeks[Math.min(r.weeks.length, Math.max(1, r.weeks.length - left + 1)) - 1].n;
};

// Print only the plan: everything else in <main> is hidden while html[data-print="plan"] is set.
function printPlan() {
  const html = document.documentElement;
  html.dataset.print = "plan";
  window.addEventListener("afterprint", () => delete html.dataset.print, { once: true });
  window.print();
}

function Settings({ profile, onSaved }: { profile: Record<string, unknown>; onSaved: (p: Record<string, unknown>) => void }) {
  const id = useId();
  const [date, setDate] = useState(s(profile.targetDate).slice(0, 10));
  const [hours, setHours] = useState(typeof profile.weeklyHours === "number" ? String(profile.weeklyHours) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const today = new Date(Date.now() + DAY).toISOString().slice(0, 10);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const h = hours ? Math.round(Number(hours)) : null;
    if (h !== null && !(h >= 1 && h <= 80)) return setErr("Weekly hours must be between 1 and 80.");
    setBusy(true); setErr("");
    const next = { ...profile, targetDate: date || null, weeklyHours: h };
    const r = await send<{ profile?: Record<string, unknown> }>("/api/profile", "PUT", next);
    setBusy(false);
    if (!r.ok) return setErr(friendlyError(r.data.error, "Could not save. Try again."));
    onSaved({ ...next, ...obj(r.data.profile), targetDate: next.targetDate, weeklyHours: next.weeklyHours });
  };
  return (
    <form className="rm-form no-print" onSubmit={save} aria-label="Plan settings">
      <label className="field" htmlFor={`${id}-d`}>Target date<input id={`${id}-d`} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="field" htmlFor={`${id}-h`}>Hours per week<input id={`${id}-h`} type="number" inputMode="numeric" min={1} max={80} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
      <button className="btn" disabled={busy}>{busy && <Loader2 size={16} className="spin" aria-hidden="true" />}Update plan</button>
      {err && <p className="error" role="alert">{err}</p>}
    </form>
  );
}

function Group({ title, list }: { title: string; list: Item[] }) {
  if (!list.length) return null;
  return (
    <div className="rm-group">
      <h4 className="dash-sub">{title}</h4>
      <ul>{list.map((i) => <li key={i.label}>{i.href ? <Link href={i.href}>{i.label}</Link> : i.label}</li>)}</ul>
    </div>
  );
}

export function RoadmapCard({ goalId, wide }: { goalId?: string; wide?: boolean }) {
  const [profile, setProfile] = useState<Record<string, unknown> | null | undefined>(undefined);
  const [rm, setRm] = useState<Roadmap | null | undefined>(undefined);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    fetch("/api/profile").then((r) => (r.ok ? r.json() : null)).then((d) => setProfile(obj(d).profile ? obj(obj(d).profile) : null)).catch(() => setProfile(null));
  }, []);
  const load = useCallback((p: Record<string, unknown> | null) => {
    const q = new URLSearchParams();
    if (goalId) q.set("goalId", goalId);
    const w = weeksUntil(s(p?.targetDate));
    if (w) q.set("weeks", String(w));
    setRm(undefined);
    fetch(`/api/roadmap${q.size ? `?${q}` : ""}`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { const r = readRoadmap(d, goalId); setRm(r); setOpen(r ? currentWeek(r) : null); }).catch(() => setRm(null));
  }, [goalId]);
  useEffect(() => { if (profile !== undefined) load(profile); }, [profile, load]);
  // Learn items that name one of the goal's topics (with cards) open the feed filtered to it.
  const [topics, setTopics] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!goalId) return;
    fetch(`/api/goals/${goalId}`).then((r) => (r.ok ? r.json() : null)).then((d) => setTopics(new Map(
      (Array.isArray(obj(d).topicStats) ? (obj(d).topicStats as unknown[]).map(obj) : []).filter((t) => s(t.name) && Number(t.items) > 0).map((t) => [s(t.name).toLowerCase(), s(t.name)]),
    ))).catch(() => {});
  }, [goalId]);
  const learnLinks = (list: Item[]) => list.map((i) => {
    const name = topics.get(i.label.toLowerCase());
    return i.href || !name ? i : { ...i, href: `/goals/${goalId}/feed?topic=${encodeURIComponent(name)}` };
  });

  const cls = `dash-card rm${wide ? " dash-wide" : ""}`;
  if (profile === undefined || rm === undefined) return <div className={`skeleton dash-skel${wide ? " dash-wide" : ""}`} aria-busy="true" />;
  const now = rm ? currentWeek(rm) : null;
  const hours = typeof profile?.weeklyHours === "number" ? profile.weeklyHours : null;
  // The date the user picked; the plan's own end date only when they have not picked one. Plain dates are local days.
  const target = s(profile?.targetDate) || rm?.targetDate || "";
  const readyBy = when(/^\d{4}-\d{2}-\d{2}$/.test(target) ? `${target}T12:00` : target);
  return (
    <section className={cls} data-testid="roadmap" aria-labelledby="rm-h">
      <div className="bp-head">
        <h2 id="rm-h" className="dash-card-h"><CalendarCheck size={18} aria-hidden="true" />Your plan to get hired</h2>
        {rm && <span className="meta">{[plural(rm.weeks.length, "week"), hours ? `${hours} h a week` : "", readyBy ? `ready by ${readyBy}` : ""].filter(Boolean).join(" · ")}</span>}
      </div>
      {profile ? <Settings profile={profile} onSaved={setProfile} />
        : <p className="muted no-print">Set your target role first. <Link href="/settings#profile">Set your target role</Link></p>}
      {!rm ? <p className="muted">No plan yet. Pick a target date and weekly hours, then update the plan.</p> : (
        <>
          <ol className="rm-weeks">
            {rm.weeks.map((w) => {
              const expanded = open === w.n;
              const state = now === null ? undefined : w.n < now ? "past" : w.n === now ? "now" : undefined;
              return (
                <li key={w.n} className="rm-week" data-state={state} aria-current={state === "now" ? "step" : undefined}>
                  <span className="rm-node" aria-hidden="true">{w.n}</span>
                  <div className="rm-body">
                    <button type="button" className="rm-toggle" aria-expanded={expanded} aria-controls={`rm-w${w.n}`} onClick={() => setOpen(expanded ? null : w.n)}>
                      <span className="rm-title">Week {w.n}{state === "now" && <span className="pill" data-state="succeeded">This week</span>}</span>
                      {w.focus && <span className="rm-focus">{w.focus}</span>}
                    </button>
                    {w.milestone && <p className="rm-mile"><Flag size={14} aria-hidden="true" /> {w.milestone}</p>}
                    <div id={`rm-w${w.n}`} className="rm-detail" hidden={!expanded}>
                      <Group title="Learn" list={learnLinks(w.learn)} />
                      <Group title="Practice" list={w.practice} />
                      <Group title="Apply" list={w.apply} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {rm.assumptions.length > 0 && <ul className="bp-notes" aria-label="Assumptions">{rm.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}
          <div className="dash-card-foot no-print"><button type="button" className="btn ghost" onClick={printPlan}><Printer size={16} aria-hidden="true" />Print plan</button></div>
        </>
      )}
    </section>
  );
}
