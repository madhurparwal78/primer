"use client";

// Skill demand for the user's role (GET /api/trends, built by the backend module, so every field is coerced).
// The chart is a plain HTML bar list: one hue, direct labels, share as text, so it reads without color or hover.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Check, ChevronRight, Minus, Newspaper, TrendingUp, X } from "lucide-react";
import { clean } from "@/components/text";
import { plural } from "@/components/format";
import { when } from "@/components/dashboard";
import { useProfile, type CareerProfile } from "@/components/career-profile";
import { PageGuide } from "@/components/page-guide";

interface Skill { skill: string; share: number; change: number | null; postings: number }
interface News { title: string; url: string; source: string; date: string; topic: string }
export interface Trends { asOf: string; sampleSize: number; skills: Skill[]; rising: string[]; declining: string[]; news: News[]; notes: string[] }

const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const strs = (x: unknown) => (Array.isArray(x) ? x.map((v) => clean(s(v) || s(obj(v).skill))).filter(Boolean) : []);

export function readTrends(v: unknown): Trends | null {
  const o = obj(v);
  if (!Array.isArray(o.skills)) return null;
  // Share is 0-100 and change is in percentage points (lib/trends.ts).
  const raw = o.skills.map(obj).filter((k) => s(k.skill) && num(k.share) !== null);
  const skills = raw.map((k) => ({
    skill: clean(s(k.skill)), share: Math.min(100, Math.max(0, num(k.share)!)),
    change: num(k.change), postings: Math.max(0, Math.round(num(k.postings) ?? 0)),
  })).sort((a, b) => b.share - a.share);
  return {
    asOf: s(o.asOf), sampleSize: Math.max(0, Math.round(num(o.sampleSize) ?? 0)), skills,
    rising: strs(o.rising), declining: strs(o.declining), notes: strs(o.notes),
    news: (Array.isArray(o.news) ? o.news.map(obj) : [])
      .filter((n) => s(n.title) && /^https?:\/\//i.test(s(n.url)))
      .map((n) => ({ title: clean(s(n.title)), url: s(n.url), source: clean(s(n.source)), date: s(n.date), topic: clean(s(n.topic)) })),
  };
}

// ponytail: name match only (case, spaces, dots, dashes); "JS" vs "JavaScript" counts as missing. Server-side canonSkill if that matters.
export const skillKey = (x: string) => x.toLowerCase().replace(/[\s._-]+/g, "");

export function trendsUrl(p: CareerProfile | null) {
  const q = new URLSearchParams();
  if (p) { q.set("roleFamily", p.roleFamily); if (p.roleTitle) q.set("title", p.roleTitle); q.set("region", p.region); }
  return `/api/trends${q.size ? `?${q}` : ""}`;
}

/** undefined while loading, null on failure. Waits for the profile so the query matches the role. */
function useTrends() {
  const [profile] = useProfile();
  const [t, setT] = useState<Trends | null | undefined>(undefined);
  const [have, setHave] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (profile === undefined) return;
    if (profile === null) { setT(null); return; } // no role yet: an empty state, not a request that 404s
    fetch(trendsUrl(profile)).then((r) => (r.ok ? r.json() : null)).then((d) => setT(readTrends(d))).catch(() => setT(null));
  }, [profile]);
  useEffect(() => {
    fetch("/api/resume").then((r) => (r.ok ? r.json() : null))
      .then((d) => { const sk = obj(obj(d).resume).skills; if (Array.isArray(sk) && sk.length) setHave(new Set(sk.map((x) => skillKey(s(x))))); })
      .catch(() => {});
  }, []);
  return { profile, t, have };
}

const pts = (c: number) => `${c > 0 ? "+" : "−"}${Math.abs(c) < 10 ? Math.abs(c).toFixed(1).replace(/\.0$/, "") : Math.round(Math.abs(c))} pts`;
function Change({ c }: { c: number | null }) {
  if (c === null) return <span className="tr-chg" data-dir="none">new</span>;
  const dir = Math.abs(c) < 0.5 ? "flat" : c > 0 ? "up" : "down";
  const Icon = dir === "up" ? ArrowUp : dir === "down" ? ArrowDown : Minus;
  return <span className="tr-chg" data-dir={dir}><Icon size={14} aria-hidden="true" />{dir === "flat" ? "steady" : pts(c)}</span>;
}

export function sampleLine(t: Trends) {
  return `From ${plural(t.sampleSize, "posting")} in the last 30 days${t.asOf && when(t.asOf) ? `, as of ${when(t.asOf)}` : ""}.`;
}

/** Horizontal bars, 0 to the next 10% above the top share, with the axis range written out. */
export function SkillBars({ t, have, limit }: { t: Trends; have: Set<string> | null; limit?: number }) {
  const rows = t.skills.slice(0, limit);
  const max = Math.max(10, Math.ceil((rows[0]?.share ?? 0) / 10) * 10);
  return (
    <figure className="tr-fig">
      <figcaption className="meta">Share of postings that ask for each skill. Change vs the previous 30 days, in percentage points.</figcaption>
      <ol className="tr-bars">
        {rows.map((k) => {
          const on = have?.has(skillKey(k.skill));
          return (
            <li key={k.skill} className="tr-row">
              <span className="tr-name">{k.skill}{on && <Check size={14} className="tr-have" aria-label="on your resume" />}</span>
              <span className="tr-track" aria-hidden="true"><i style={{ width: `${(k.share / max) * 100}%` }} /></span>
              <span className="tr-val"><strong>{Math.round(k.share)}%</strong><Change c={k.change} /></span>
              <span className="sr-only">{`${k.postings} postings`}</span>
            </li>
          );
        })}
      </ol>
      <p className="tr-axis meta" aria-hidden="true"><span>0%</span><span>{max}%</span></p>
    </figure>
  );
}

function Chips({ label, items, dir }: { label: string; items: string[]; dir: "up" | "down" }) {
  if (!items.length) return null;
  return (
    <div className="tr-chips">
      <h3 className="dash-sub">{dir === "up" ? <ArrowUp size={16} aria-hidden="true" /> : <ArrowDown size={16} aria-hidden="true" />}{label}</h3>
      <ul>{items.map((x) => <li key={x} className="pill">{x}</li>)}</ul>
    </div>
  );
}

function Empty({ t, profile }: { t: Trends | null; profile: CareerProfile | null | undefined }) {
  if (profile === null) return <><p className="muted">Set your target role and region to see skill trends.</p><Link className="btn" href="/settings#profile">Set your target role</Link></>;
  if (!t) return <p className="muted">Skill trends are not available right now. Try again later.</p>;
  return <p className="muted">{`Not enough postings${profile?.roleTitle ? ` for ${profile.roleTitle}` : ""} in the last 30 days to show trends (${plural(t.sampleSize, "posting")}).`}</p>;
}

/** Compact dashboard card: top 5 skills and the sample they come from. */
export function TrendsCard() {
  const { profile, t, have } = useTrends();
  if (t === undefined) return <div className="skeleton dash-skel" aria-busy="true" />;
  const ok = t && t.skills.length > 0;
  return (
    <section className="dash-card" data-testid="dash-trends" aria-labelledby="dash-trends-h">
      <h2 id="dash-trends-h" className="dash-card-h"><TrendingUp size={18} aria-hidden="true" />In demand for your role</h2>
      <div className="dash-card-body">
        {ok ? <><SkillBars t={t} have={have} limit={5} /><p className="meta">{sampleLine(t)}</p></> : <Empty t={t} profile={profile} />}
      </div>
      {ok && <div className="dash-card-foot"><Link className="btn" href="/trends">See all trends <ChevronRight size={16} aria-hidden="true" /></Link></div>}
    </section>
  );
}

export function TrendsView() {
  const { profile, t, have } = useTrends();
  if (t === undefined) return <div className="skeleton dash-skel" aria-busy="true" data-testid="trends" />;
  const who = profile ? [profile.roleTitle, profile.region === "india" ? "India" : ""].filter(Boolean).join(" · ") : "";
  const top = t?.skills.slice(0, 12) ?? [];
  const missing = have ? top.filter((k) => !have.has(skillKey(k.skill))) : [];
  const got = have ? top.filter((k) => have.has(skillKey(k.skill))) : [];
  return (
    <div className="tr-page" data-testid="trends">
      <header className="tr-head">
        <h1>Skill trends</h1>
        <p className="muted">{who ? `What employers hiring for ${who} ask for.` : "What employers ask for."}
          {profile && <>{" "}<Link href="/settings#profile">Change role</Link></>}</p>
        <PageGuide page="trends" />
      </header>
      {!t || !t.skills.length ? <Empty t={t} profile={profile} /> : (
        <>
          <section className="panel tr-sec" aria-labelledby="tr-top-h">
            <h2 id="tr-top-h" className="section-title">Top skills by share of postings</h2>
            <SkillBars t={t} have={have} limit={12} />
            <p className="meta" data-testid="trends-sample">{sampleLine(t)}{have && " ✓ marks skills on your resume."}</p>
            {t.notes.length > 0 && <ul className="bp-notes">{t.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          </section>
          {(t.rising.length > 0 || t.declining.length > 0) && (
            <section className="panel tr-sec" aria-label="Rising and declining skills">
              <Chips label="Rising" items={t.rising} dir="up" />
              <Chips label="Declining" items={t.declining} dir="down" />
            </section>
          )}
          <section className="panel tr-sec" aria-labelledby="tr-you-h" data-testid="trends-gap">
            <h2 id="tr-you-h" className="section-title">You vs the top {top.length}</h2>
            {have ? (
              <div className="tr-gap">
                <div><h3 className="dash-sub"><Check size={16} aria-hidden="true" />On your resume ({got.length})</h3>
                  {got.length ? <ul>{got.map((k) => <li key={k.skill} className="pill">{k.skill}</li>)}</ul> : <p className="muted">None of the top skills yet.</p>}</div>
                <div><h3 className="dash-sub"><X size={16} aria-hidden="true" />Missing ({missing.length})</h3>
                  {missing.length ? <ul>{missing.map((k) => <li key={k.skill} className="pill">{k.skill}</li>)}</ul> : <p className="muted">You list all of them.</p>}</div>
                <p className="meta">Matched by name against your resume&apos;s skills section. If you have a skill under another name, add it there.</p>
              </div>
            ) : <p className="muted">Add a skills section to your resume to see which of these you already show. <Link href="/resume">Open resume</Link></p>}
          </section>
        </>
      )}
      {t && t.news.length > 0 && (
        <section className="panel tr-sec" aria-labelledby="tr-news-h">
          <h2 id="tr-news-h" className="section-title"><Newspaper size={16} aria-hidden="true" /> Latest news</h2>
          <ul className="tr-news">
            {t.news.slice(0, 10).map((n) => (
              <li key={n.url}>
                <a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a>
                <span className="meta">{[n.source, when(n.date), n.topic].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
