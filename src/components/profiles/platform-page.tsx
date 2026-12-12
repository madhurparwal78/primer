"use client";

// One platform as a three-step stepper: bring the profile in, see what recruiters see, improve wording.
// Steps 2 and 3 need a saved profile, so they stay locked until step 1 is done.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { base, hasContent, obj, PlatformInfo, PlatformProfile, readPlatform, readPlatformProfile } from "./shared";
import { ImportStep } from "./step-import";
import { ChecksStep } from "./step-checks";
import { ImproveStep } from "./step-improve";

type Step = 1 | 2 | 3;
const STEPS: { n: Step; title: string; lede: (name: string) => string; testid: string }[] = [
  { n: 1, title: "Bring in your profile", testid: "profile-import",
    lede: (name) => `Paste the link to your ${name} profile and Primer reads it, or paste the text or upload a file. You check what we read before anything is saved.` },
  { n: 2, title: "See what recruiters see", testid: "profile-checks",
    lede: (name) => `We look at your ${name} profile the way a recruiter search does, score it, and list what to fix first.` },
  { n: 3, title: "Improve wording", testid: "profile-rewrite",
    lede: (name) => `Get new wording built only from facts in your resume and profile. Nothing is posted: copy what you like into ${name} yourself.` },
];

export function PlatformPage({ info, onBack }: { info: PlatformInfo; onBack: () => void }) {
  // Fields, rules and import steps come from the full registry view; relevance stays the ranked list's.
  const [full, setFull] = useState<PlatformInfo | null | "error">(null);
  const [saved, setSaved] = useState<PlatformProfile | null | "error" | undefined>(undefined);
  const load = useCallback(() => {
    setFull(null);
    setSaved(undefined);
    fetch(`/api/platforms/${encodeURIComponent(info.id)}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => { const p = readPlatform(obj(d).platform); setFull(p ? { ...p, relevance: info.relevance } : "error"); }, () => setFull("error"));
    fetch(base(info.id)).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => {
      const p = obj(d).profile ? readPlatformProfile(obj(d).profile, info.id) : null;
      setSaved(p && hasContent(p) ? p : null);
    }).catch(() => setSaved("error"));
  }, [info.id, info.relevance]);
  useEffect(load, [load]);

  return (
    <div className="profiles-page" data-testid="profiles">
      <a href="/profiles" className="btn ghost pp-back" onClick={(e) => { e.preventDefault(); onBack(); }} data-testid="platform-back"><ArrowLeft size={16} aria-hidden="true" /> All platforms</a>
      <h1>{info.name}</h1>
      {info.why && <p className="lede">{info.why}{info.url && <> <a href={info.url} target="_blank" rel="noreferrer">Open {info.name}</a></>}</p>}
      {full === "error" || saved === "error" ? (
        <div className="error-box" role="alert"><p>Could not load {info.name}. Check your connection, then try again.</p><button type="button" className="btn" onClick={load}>Try again</button></div>
      ) : full && saved !== undefined ? (
        <Stepper info={full} initial={saved} />
      ) : <div className="skeleton list-skel" aria-busy="true" />}
    </div>
  );
}

function Stepper({ info, initial }: { info: PlatformInfo; initial: PlatformProfile | null }) {
  const [saved, setSaved] = useState(initial);
  const [step, setStep] = useState<Step>(initial ? 2 : 1);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // Move focus to the new step's heading after a user action, not on first render.
  useEffect(() => { if (moved.current) heading.current?.focus(); }, [step]);
  const go = (n: Step) => { moved.current = true; setStep(n); };
  const cur = STEPS[step - 1];

  return (
    <div className="pp-panel">
      <nav aria-label={`Steps for ${info.name}`}>
        <ol className="pp-stepper">
          {STEPS.map((x) => (
            <li key={x.n}>
              <button type="button" className="pp-step" aria-current={step === x.n ? "step" : undefined} disabled={x.n > 1 && !saved}
                data-done={(x.n === 1 && !!saved) || undefined} onClick={() => go(x.n)} data-testid={`profile-step-${x.n}`}>
                <span className="pp-step-n" aria-hidden="true">{x.n === 1 && saved ? <Check size={14} /> : x.n}</span>
                <span><span className="sr-only">Step {x.n}: </span>{x.title}{x.n === 1 && saved && <span className="sr-only"> (done)</span>}</span>
              </button>
            </li>
          ))}
        </ol>
        {!saved && <p className="meta pp-step-lock">Steps 2 and 3 open once your profile is saved.</p>}
      </nav>
      <section className="panel pp-sec" data-testid={cur.testid} aria-labelledby={`pp-step-h-${info.id}`}>
        <p className="kicker">Step {step} of 3</p>
        <h2 id={`pp-step-h-${info.id}`} ref={heading} tabIndex={-1}>{cur.title}</h2>
        <p className="pp-step-lede">{cur.lede(info.name)}</p>
        {step === 1 ? <ImportStep info={info} saved={saved} onSaved={(p) => { setSaved(p); go(2); }} onNext={() => go(2)} />
          : step === 2 ? <ChecksStep info={info} onNext={() => go(3)} />
          : <ImproveStep info={info} />}
      </section>
    </div>
  );
}
