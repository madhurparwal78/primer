"use client";

// Step 3: suggested wording built from the resume and saved profile; the user copies what they like.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, Sparkles } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";
import { base, CopyBtn, Count, Field, GoalPick, obj, PlatformInfo, readRewrite, Rewrite, useCopy, useJobGoals } from "./shared";

export function ImproveStep({ info }: { info: PlatformInfo }) {
  const { id: platform, name, fields } = info;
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
    <div className="pp-step-body">
      {ph.s !== "running" && (
        <div className="pp-start">
          <GoalPick goals={goals} value={goalId} onChange={setGoalId} testid="profile-rewrite-goal" label="Write it for" />
          <button type="button" className={ph.s === "done" ? "btn" : "btn primary"} onClick={start} disabled={hasResume !== true}
            aria-describedby={hasResume === false ? `pp-rw-need-${platform}` : undefined} data-testid="profile-rewrite-start">
            <Sparkles size={16} aria-hidden="true" /> {ph.s === "done" ? "Suggest again" : "Suggest improvements"}
          </button>
          {hasResume === false && <p id={`pp-rw-need-${platform}`} className="meta" data-testid="profile-rewrite-need-resume">Suggestions only use facts from your resume, so add it first. <Link href="/resume">Add your resume</Link></p>}
        </div>
      )}
      {ph.s === "idle" && hasResume === true && <p className="muted">No suggestions yet. Press Suggest improvements to get some.</p>}
      {ph.s === "failed" && <p className="error" role="alert">{ph.msg}</p>}
      {ph.s === "running" && (
        <div className="tailor-running" role="status" data-testid="profile-rewrite-running">
          <p><Loader2 size={18} className="spin" aria-hidden="true" /> Reading your resume and {name} profile, then writing suggestions.</p>
          <div className="bar indeterminate" aria-hidden="true"><i /></div>
          <p className="meta">On a local model this can take a few minutes. You can leave this page and come back.</p>
        </div>
      )}
      {ph.s === "done" && <RewriteView key={JSON.stringify(ph.r).length} platform={platform} fields={fields} r={ph.r} />}
    </div>
  );
}

function RewriteView({ platform, fields, r }: { platform: string; fields: Field[]; r: Rewrite }) {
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
          {r.skills.add.length > 0 && <><p className="meta">Add these. Your resume already shows them.</p><ul className="kw kw-miss">{r.skills.add.map((k) => <li key={k}>{k}</li>)}</ul></>}
          {r.skills.reorder.length > 0 && <><p className="meta">Put these first, in this order.</p><ol className="pp-order">{r.skills.reorder.map((k) => <li key={k}>{k}</li>)}</ol></>}
        </div>
      )}
      <p className="meta">Nothing here is posted anywhere. <Link href="/resume">Your resume</Link> stays as it is.</p>
    </div>
  );
}
