"use client";

// Step 2: the checks a recruiter search implies, with a score, missing search words and resume mismatches.
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Check, CircleDashed, RefreshCw, TriangleAlert } from "lucide-react";
import { ProgressRing } from "@/components/progress-ring";
import { base, Checks, GoalPick, PlatformInfo, readChecks, Status, useJobGoals } from "./shared";

const GROUPS: { status: Status; label: string }[] = [
  { status: "fail", label: "Fix these first" }, { status: "warn", label: "Worth improving" }, { status: "pass", label: "Already good" },
];

export function ChecksStep({ info, onNext }: { info: PlatformInfo; onNext: () => void }) {
  const { id: platform, name } = info;
  const goals = useJobGoals();
  const [goalId, setGoalId] = useState("");
  const [c, setC] = useState<{ s: "loading" | "error" } | { s: "done"; c: Checks }>({ s: "loading" });
  const load = useCallback(() => {
    setC({ s: "loading" });
    fetch(`${base(platform)}/checks${goalId ? `?goalId=${encodeURIComponent(goalId)}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => setC({ s: "done", c: readChecks(d) })).catch(() => setC({ s: "error" }));
  }, [platform, goalId]);
  useEffect(load, [load]);

  const x = c.s === "done" ? c.c : null;
  const fails = x?.items.filter((i) => i.status === "fail").length ?? 0;
  const warns = x?.items.filter((i) => i.status === "warn").length ?? 0;
  return (
    <div className="pp-step-body" aria-busy={c.s === "loading"}>
      <div className="pp-start">
        <GoalPick goals={goals} value={goalId} onChange={setGoalId} testid="profile-checks-goal" label="Check it for" />
        <button type="button" className="btn ghost" onClick={load} disabled={c.s === "loading"}>
          <RefreshCw size={16} aria-hidden="true" className={c.s === "loading" ? "spin" : undefined} /> {c.s === "loading" ? "Checking…" : "Check again"}
        </button>
      </div>
      {c.s === "error" && <p className="error" role="alert">Could not check your profile. Press Check again in a moment.</p>}
      {c.s === "loading" && <div className="skeleton list-skel" />}
      {x && (
        <div className="pp-checks">
          <div className="pp-score">
            <ProgressRing value={x.score / 100} size={88} label={`${name} profile score`} />
            <p className="meta">
              Your score out of 100: how complete your {name} profile is and how easily a recruiter search finds it{goalId ? " for this job" : ""}.{" "}
              {fails + warns === 0 ? "Nothing to fix right now." : `${fails} to fix first, ${warns} worth improving.`}
            </p>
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
                    {i.fix && i.status !== "pass" && <p className="pp-fix"><span>What to do:</span> {i.fix}</p>}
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
              <h3>Words recruiters search for</h3>
              <p className="meta">Recruiters type these when they look for someone like you. Add the missing ones only where they are true.</p>
              <ul className="pp-kw" data-testid="profile-keywords">
                {[...x.searchKeywords].sort((a, b) => Number(a.inProfile) - Number(b.inProfile)).map((k) => (
                  <li key={k.term} data-in={k.inProfile || undefined}>
                    {k.inProfile ? <Check size={16} aria-hidden="true" /> : <CircleDashed size={16} aria-hidden="true" />}
                    <span>{k.term}</span>
                    <small>{k.inProfile ? (k.where.length ? `in your ${k.where.join(", ")}` : "in your profile") : "not in your profile"}</small>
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
          {!x.items.length && !x.searchKeywords.length && !x.consistency.length && <p className="muted">No results came back. Press Check again.</p>}
        </div>
      )}
      {info.rules.length > 0 && <RulesList info={info} />}
      <div className="row">
        <button type="button" className="btn primary" onClick={onNext} data-testid="profile-next-improve">Next: improve wording <ArrowRight size={16} aria-hidden="true" /></button>
      </div>
    </div>
  );
}

/** Everything the checks look for on this platform, each with the page it comes from. */
function RulesList({ info }: { info: PlatformInfo }) {
  return (
    <details className="more pp-rules" data-testid="platform-rules">
      <summary>What we look for on {info.name} ({info.rules.length})</summary>
      <ul className="pp-items">
        {info.rules.map((r) => (
          <li key={r.id} data-status={r.level}>
            <p className="pp-item-h"><strong>{r.label}</strong><span className="meta">{r.level === "fail" ? "Must have" : "Nice to have"}</span></p>
            {r.why && !r.why.includes("{") && <p className="pp-why">{r.why.replace(/^./, (c) => c.toUpperCase())}</p>}
            {/^https?:\/\//.test(r.source) && <a className="meta" href={r.source} target="_blank" rel="noreferrer">Where this comes from</a>}
          </li>
        ))}
      </ul>
    </details>
  );
}
