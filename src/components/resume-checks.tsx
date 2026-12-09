"use client";

// Honest resume checks (GET /api/resume/checks?goalId=): what a parser and a skimming recruiter actually see.
// No pass/fail "ATS score"; the one number shown is the recruiter search match for a chosen job goal.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { clean } from "@/components/text";

type Severity = "high" | "medium" | "low";
interface Checks {
  parseSafety: { ok: boolean; issues: string[] };
  skim: { lines: { text: string; strong?: boolean }[]; issues: string[] };
  length: { estimatedPages: number; recommended: string; ok: boolean };
  regional: { issues: string[] };
  knockouts: { issue: string; severity: Severity }[];
  searchMatch: { score: number; matched: string[]; missing: string[] } | null;
}

const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
// Issues may be plain strings or {message|issue|text}.
const texts = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x) || s(obj(x).message) || s(obj(x).issue) || s(obj(x).text)).filter(Boolean) : []);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// topThird may be text, a list of lines, or a structured header; render whichever arrives as resume lines.
function skimLines(v: unknown): { text: string; strong?: boolean }[] {
  if (typeof v === "string") return v.split(/\n+/).map((t) => ({ text: t.trim() })).filter((l) => l.text).map((l, i) => (i === 0 ? { ...l, strong: true } : l));
  if (Array.isArray(v)) return v.map((x, i) => ({ text: s(x) || s(obj(x).text), strong: i === 0 })).filter((l) => l.text);
  const o = obj(v);
  const role = (e: unknown) => { const x = obj(e); return [[s(x.title), s(x.company)].filter(Boolean).join(", "), [s(x.start), s(x.end)].filter(Boolean).join(" – ") || s(x.dates)].filter(Boolean).join("  ·  "); };
  return [
    { text: s(o.name), strong: true }, { text: s(o.headline) },
    { text: role(o.current ?? o.currentRole) }, { text: role(o.previous ?? o.previousRole) },
    { text: s(o.education) || role(o.education) },
    ...texts(o.lines).map((text) => ({ text })),
  ].filter((l) => l.text);
}

function readChecks(v: unknown): Checks {
  const o = obj(v), p = obj(o.parseSafety), k = obj(o.skim), l = obj(o.length), m = o.searchMatch ? obj(o.searchMatch) : null;
  return {
    parseSafety: { ok: p.ok === true, issues: texts(p.issues) },
    skim: { lines: skimLines(k.topThird), issues: texts(k.issues) },
    length: { estimatedPages: num(l.estimatedPages), recommended: s(l.recommended) || "1-2", ok: l.ok === true },
    regional: { issues: texts(obj(o.regional).issues) },
    knockouts: (Array.isArray(o.knockouts) ? o.knockouts : []).map((x) => {
      const q = obj(x), sev = s(q.severity).toLowerCase();
      return { issue: s(q.issue) || s(x), severity: (sev === "high" || sev === "low" ? sev : "medium") as Severity };
    }).filter((x) => x.issue),
    searchMatch: m ? { score: Math.round(Math.min(100, Math.max(0, num(m.score) <= 1 && num(m.score) > 0 ? num(m.score) * 100 : num(m.score)))), matched: texts(m.matched), missing: texts(m.missing) } : null,
  };
}

const PAGES: Record<string, string> = { "1": "one page", "1-2": "one to two pages", "2": "two pages" };
const SEV: Record<Severity, string> = { high: "High risk", medium: "Medium risk", low: "Low risk" };

function Status({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return (
    <p className="rc-status" data-ok={ok || undefined}>
      {ok ? <Check size={16} aria-hidden="true" /> : <TriangleAlert size={16} aria-hidden="true" />}{ok ? good : bad}
    </p>
  );
}
const Issues = ({ items }: { items: string[] }) => (items.length ? <ul className="rc-issues">{items.map((i) => <li key={i}>{clean(i)}</li>)}</ul> : null);

/** `stamp` changes after each resume save so the checks re-run on the saved content. */
export function ResumeChecks({ goals, goalId, onGoal, stamp }: {
  goals: { id: string; title: string }[] | null; goalId: string; onGoal: (id: string) => void; stamp: number;
}) {
  const [c, setC] = useState<{ state: "loading" | "error" | "empty" } | { state: "done"; c: Checks }>({ state: "loading" });
  const load = useCallback(() => {
    setC({ state: "loading" });
    fetch(`/api/resume/checks${goalId ? `?goalId=${encodeURIComponent(goalId)}` : ""}`)
      .then(async (r) => {
        if (r.ok) {
          const body = await r.json();
          return setC(body?.empty ? { state: "empty" } : { state: "done", c: readChecks(body) });
        }
        const e = (await r.json().catch(() => ({}))) as { code?: string };
        if (r.status === 404 && e.code === "no_resume") return setC({ state: "empty" });
        throw r.status;
      })
      .catch(() => setC({ state: "error" }));
  }, [goalId]);
  useEffect(() => {
    // A short pause so a burst of autosaves runs the checks once.
    const t = setTimeout(load, stamp ? 1200 : 0);
    return () => clearTimeout(t);
  }, [load, stamp]);

  const x = c.state === "done" ? c.c : null;
  return (
    <section className="panel rc no-print" data-testid="resume-checks" aria-labelledby="rc-h" aria-busy={c.state === "loading"}>
      <div className="panel-head">
        <h2 id="rc-h">Resume checks</h2>
        <button type="button" className="btn ghost" onClick={load} disabled={c.state === "loading" || c.state === "empty"} aria-label="Run the checks again">
          <RefreshCw size={16} aria-hidden="true" className={c.state === "loading" ? "spin" : undefined} /> {c.state === "loading" ? "Checking" : "Re-check"}
        </button>
      </div>
      {c.state === "empty" && <p className="muted" data-testid="resume-checks-empty">Add your resume to run checks.</p>}
      {c.state === "error" && <p className="error" role="alert">Could not run the checks. Try Re-check in a moment.</p>}
      {c.state === "loading" && !x && <div className="skeleton list-skel" />}
      {x && (
        <div className="rc-list">
          <section className="rc-sec" aria-labelledby="rc-parse">
            <h3 id="rc-parse">Parse safety</h3>
            <Status ok={x.parseSafety.ok && !x.parseSafety.issues.length} good="Tracking systems can read every section." bad="Some parts may not be read correctly." />
            <Issues items={x.parseSafety.issues} />
          </section>

          <section className="rc-sec" aria-labelledby="rc-skim">
            <h3 id="rc-skim">The 7-second view</h3>
            <p className="muted">Recruiters spend about seven seconds on a first look: name, current title and company, dates, education. This is what they see.</p>
            {x.skim.lines.length > 0 ? (
              <div className="rc-skim" aria-label="Top third of your resume">
                {x.skim.lines.map((l, i) => <p key={i} className={l.strong ? "rc-skim-name" : undefined}>{clean(l.text)}</p>)}
              </div>
            ) : <p className="muted">Nothing to show yet. Add your name and most recent role.</p>}
            <Issues items={x.skim.issues} />
          </section>

          <section className="rc-sec" aria-labelledby="rc-len">
            <h3 id="rc-len">Length for your level</h3>
            <Status ok={x.length.ok}
              good={`About ${x.length.estimatedPages || 1} ${x.length.estimatedPages === 1 ? "page" : "pages"}. Right for your level (${PAGES[x.length.recommended] ?? x.length.recommended}).`}
              bad={`About ${x.length.estimatedPages || 1} ${x.length.estimatedPages === 1 ? "page" : "pages"}. For your level, aim for ${PAGES[x.length.recommended] ?? x.length.recommended}.`} />
          </section>

          <section className="rc-sec" aria-labelledby="rc-reg">
            <h3 id="rc-reg">Regional norms</h3>
            {x.regional.issues.length ? <Issues items={x.regional.issues} /> : <Status ok good="Nothing out of place for where you are applying." bad="" />}
          </section>

          <section className="rc-sec" aria-labelledby="rc-ko">
            <h3 id="rc-ko">Knock-out risks</h3>
            {x.knockouts.length ? (
              <ul className="rc-ko">
                {x.knockouts.map((k) => (
                  <li key={k.issue} data-sev={k.severity}><span className="rc-sev">{SEV[k.severity]}</span>{clean(k.issue)}</li>
                ))}
              </ul>
            ) : <Status ok good="No obvious reasons for an automatic rejection." bad="" />}
          </section>

          <section className="rc-sec" aria-labelledby="rc-match">
            <h3 id="rc-match">Recruiter search match</h3>
            <p className="muted">Recruiters search their ATS for skills and titles; this is how well your resume matches those searches. It is not a pass/fail robot.</p>
            {goals === null ? <p className="status" aria-busy="true">Loading goals…</p> : goals.length === 0 ? (
              <p className="status">No job goals yet. <Link href="/">Create one from a job description</Link> to see this.</p>
            ) : (
              <>
                <div className="match-row">
                  <label className="field">
                    <span>Job goal</span>
                    <select value={goalId} onChange={(e) => onGoal(e.target.value)} data-testid="resume-match-goal">
                      {goals.map((g) => <option key={g.id} value={g.id}>{clean(g.title)}</option>)}
                    </select>
                  </label>
                  <button type="button" className="btn" onClick={load} disabled={c.state === "loading" || !goalId} data-testid="resume-match-btn">
                    {c.state === "loading" ? "Checking…" : "Check match"}
                  </button>
                </div>
                {x.searchMatch ? (
                  <div className="match-result">
                    <p className="match-score" data-testid="resume-match-score"><strong>{x.searchMatch.score}</strong><span>/ 100 recruiter search match</span></p>
                    {x.searchMatch.matched.length > 0 && <><h4>Already on your resume</h4><ul className="kw kw-ok">{x.searchMatch.matched.map((k) => <li key={k}>{k}</li>)}</ul></>}
                    {x.searchMatch.missing.length > 0 && <><h4>Missing, if true for you</h4><ul className="kw kw-miss">{x.searchMatch.missing.map((k) => <li key={k}>{k}</li>)}</ul></>}
                  </div>
                ) : <p className="muted">No match for this goal yet.</p>}
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
