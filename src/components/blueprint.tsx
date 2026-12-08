"use client";

// 'Your interview loop': the rounds a user at this role x level x region should expect (GET /api/blueprint),
// as a vertical journey. Each round links to the closest practice: cards on a matching topic, a test, or a mock.
import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, ClipboardCheck, Mic, Route } from "lucide-react";
import { clean } from "@/components/text";
import { levelLabel, readProfile, type CareerProfile } from "@/components/career-profile";

interface Round { id: string; name: string; what: string; scoredOn: string[]; prepTopics: string[]; questionTypes: string[]; weight: number }
interface Blueprint { rounds: Round[]; notes: string[] }

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
function readBlueprint(v: unknown): Blueprint | null {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!o || !Array.isArray(o.rounds)) return null;
  const rounds = o.rounds
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && typeof (r as { name?: unknown }).name === "string")
    .map((r, i) => ({
      id: typeof r.id === "string" && r.id ? r.id : `round-${i}`, name: r.name as string, what: typeof r.what === "string" ? r.what : "",
      scoredOn: strs(r.scoredOn), prepTopics: strs(r.prepTopics), questionTypes: strs(r.questionTypes),
      weight: typeof r.weight === "number" ? r.weight : 0,
    }));
  return rounds.length ? { rounds, notes: strs(o.notes) } : null;
}

// Rounds answered with a timed set of right/wrong questions are practised with a test, the rest out loud in a mock.
const TESTABLE = /aptitude|quant|logical|verbal|fundamental|mcq|multiple|online assessment|\boa\b|written/i;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function practice(r: Round, goalId?: string, topics: string[] = []) {
  const links: { href: string; label: string; icon: React.ReactNode }[] = [];
  const topic = topics.find((t) => r.prepTopics.some((p) => norm(t).includes(norm(p)) || norm(p).includes(norm(t))));
  if (goalId && topic) links.push({ href: `/goals/${goalId}/feed?topic=${encodeURIComponent(topic)}`, label: `Study ${clean(topic)}`, icon: <BookOpen size={16} aria-hidden="true" /> });
  if (goalId && TESTABLE.test([r.id, r.name, ...r.questionTypes].join(" "))) links.push({ href: `/goals/${goalId}/test`, label: "Take a test", icon: <ClipboardCheck size={16} aria-hidden="true" /> });
  links.push({ href: `/mock?round=${encodeURIComponent(r.id)}`, label: "Mock this round", icon: <Mic size={16} aria-hidden="true" /> });
  return links;
}

/**
 * `goalId` and `topics` let rounds link into that goal's cards and tests. `wide` spans the dashboard grid.
 * Without a profile it shows one line pointing at setup instead of a generic loop.
 */
export function BlueprintCard({ goalId, topics, wide, profile: given }: { goalId?: string; topics?: string[]; wide?: boolean; profile?: CareerProfile | null }) {
  const [bp, setBp] = useState<Blueprint | null | undefined>(undefined);
  const [profile, setProfile] = useState<CareerProfile | null | undefined>(given);
  useEffect(() => {
    fetch("/api/blueprint").then((r) => (r.ok ? r.json() : null)).then((d: { blueprint?: unknown } | null) => {
      setBp(readBlueprint(d?.blueprint));
      const o = d?.blueprint && typeof d.blueprint === "object" ? (d.blueprint as Record<string, unknown>) : null;
      if (given === undefined && o) setProfile(readProfile({ ...o, roleTitle: "", targetCompanies: [] }));
    }).catch(() => setBp(null));
  }, [given]);

  const cls = `dash-card bp${wide ? " dash-wide" : ""}`;
  if (bp === undefined) return <div className={`skeleton dash-skel${wide ? " dash-wide" : ""}`} aria-busy="true" />;
  if (!bp) {
    return (
      <section className={cls} data-testid="blueprint" aria-labelledby="bp-h">
        <h2 id="bp-h" className="dash-card-h"><Route size={18} aria-hidden="true" />Your interview loop</h2>
        <p className="muted">Tell Primer your target role and level to see the rounds to expect and what each one is scored on.</p>
        <div className="dash-card-foot"><Link className="btn" href="/settings#profile">Set your target role</Link></div>
      </section>
    );
  }
  const who = profile ? [profile.roleTitle, levelLabel(profile.level), profile.region === "india" ? "India" : ""].filter(Boolean).join(" · ") : "";
  return (
    <section className={cls} data-testid="blueprint" aria-labelledby="bp-h">
      <div className="bp-head">
        <h2 id="bp-h" className="dash-card-h"><Route size={18} aria-hidden="true" />Your interview loop</h2>
        {who && <span className="meta">{who}</span>}
      </div>
      <p className="muted">Typical rounds for this role and level. Real loops vary by company; ask the recruiter for yours.</p>
      <ol className="bp-rounds">
        {bp.rounds.map((r, i) => (
          <li key={r.id} className="bp-round">
            <span className="bp-num" aria-hidden="true">{i + 1}</span>
            <div className="bp-body">
              <h3 className="bp-name">{clean(r.name)}</h3>
              {r.what && <p>{clean(r.what)}</p>}
              {r.scoredOn.length > 0 && (
                <p className="bp-scored"><span className="meta">Scored on</span> {r.scoredOn.map((s) => clean(s)).join(" · ")}</p>
              )}
              {r.prepTopics.length > 0 && (
                <ul className="bp-topics" aria-label={`Prep topics for ${clean(r.name)}`}>{r.prepTopics.slice(0, 8).map((t) => <li key={t}>{clean(t)}</li>)}</ul>
              )}
              <div className="bp-links">
                {practice(r, goalId, topics).map((l) => <Link key={l.href} className="btn" href={l.href}>{l.icon} {l.label}</Link>)}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {bp.notes.length > 0 && <ul className="bp-notes">{bp.notes.map((n) => <li key={n}>{clean(n)}</li>)}</ul>}
    </section>
  );
}
