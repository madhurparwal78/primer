"use client";

// Career profile: what the user is aiming for (role, level, region, companies). Every hiring feature reads it.
// GET/PUT /api/profile is owned by the backend module, so the response is coerced before use.
import { useEffect, useId, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Loader2, Target } from "lucide-react";
import { send } from "@/components/careers";
import { friendlyError } from "@/components/format";

export const ROLE_FAMILIES = [
  { value: "software", label: "Software engineering" },
  { value: "data", label: "Data and analytics" },
  { value: "product", label: "Product management" },
  { value: "design", label: "Design" },
  { value: "sales", label: "Sales" },
  { value: "marketing", label: "Marketing" },
  { value: "operations", label: "Operations" },
  { value: "other", label: "Something else" },
] as const;
export const LEVELS = [
  { value: "fresher", label: "Fresher / student", note: "First job or internship" },
  { value: "mid", label: "Mid-level", note: "A few years in, owns features end to end" },
  { value: "senior", label: "Senior", note: "Leads projects, mentors others" },
  { value: "staff", label: "Staff / principal", note: "Sets direction across teams" },
  { value: "manager", label: "Manager", note: "Leads people" },
] as const;
export const REGIONS = [
  { value: "india", label: "India", note: "Naukri-style profiles, notice period, CTC norms" },
  { value: "global", label: "Elsewhere", note: "US, UK, EU and remote-first norms" },
] as const;

export type RoleFamily = (typeof ROLE_FAMILIES)[number]["value"];
export type CareerLevel = (typeof LEVELS)[number]["value"];
export type Region = (typeof REGIONS)[number]["value"];
export interface CareerProfile { roleFamily: RoleFamily; roleTitle: string; level: CareerLevel; region: Region; yearsExperience: number | null; targetCompanies: string[] }

const pick = <T extends string>(opts: readonly { value: T }[], v: unknown): T | null => (opts.some((o) => o.value === v) ? (v as T) : null);
export function readProfile(v: unknown): CareerProfile | null {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  const roleFamily = pick(ROLE_FAMILIES, o?.roleFamily), level = pick(LEVELS, o?.level), region = pick(REGIONS, o?.region);
  if (!o || !roleFamily || !level || !region) return null;
  const y = o.yearsExperience;
  return {
    roleFamily, level, region,
    roleTitle: typeof o.roleTitle === "string" ? o.roleTitle : "",
    yearsExperience: typeof y === "number" && Number.isFinite(y) ? y : null,
    targetCompanies: Array.isArray(o.targetCompanies) ? o.targetCompanies.filter((c): c is string => typeof c === "string" && !!c.trim()) : [],
  };
}
export const levelLabel = (l: CareerLevel) => LEVELS.find((x) => x.value === l)?.label ?? l;

/** undefined while loading; null when the user has not set one up (or the API is not there yet). */
export function useProfile() {
  const [profile, setProfile] = useState<CareerProfile | null | undefined>(undefined);
  useEffect(() => {
    fetch("/api/profile").then((r) => (r.ok ? r.json() : null))
      .then((d: { profile?: unknown } | null) => setProfile(readProfile(d?.profile))).catch(() => setProfile(null));
  }, []);
  return [profile, setProfile] as const;
}

function Choice<T extends string>({ name, legend, opts, value, onChange }: {
  name: string; legend: string; opts: readonly { value: T; label: string; note?: string }[]; value: T | ""; onChange: (v: T) => void;
}) {
  return (
    <fieldset className="pf-choices">
      <legend>{legend}</legend>
      <div className="pf-opts">
        {opts.map((o) => (
          <label key={o.value} className="pf-opt">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="pf-opt-text"><strong>{o.label}</strong>{o.note && <small>{o.note}</small>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The 3-step setup. `flat` shows every step at once (Settings); otherwise one step at a time (home dashboard).
 */
export function ProfileForm({ initial, flat, onSaved, onSkip }: { initial?: CareerProfile | null; flat?: boolean; onSaved: (p: CareerProfile) => void; onSkip?: () => void }) {
  const uid = useId();
  const [step, setStep] = useState(0);
  const [roleFamily, setRoleFamily] = useState<RoleFamily | "">(initial?.roleFamily ?? "");
  const [roleTitle, setRoleTitle] = useState(initial?.roleTitle ?? "");
  const [level, setLevel] = useState<CareerLevel | "">(initial?.level ?? "");
  const [years, setYears] = useState(initial?.yearsExperience == null ? "" : String(initial.yearsExperience));
  const [region, setRegion] = useState<Region | "">(initial?.region ?? "");
  const [companies, setCompanies] = useState(initial?.targetCompanies.join(", ") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const missing = [!roleFamily && "a role family", !level && "a level", !region && "a region"].filter(Boolean) as string[];
  const stepOk = [!!roleFamily, !!level, !!region];

  const steps = [
    <div key="role" className="pf-step">
      <Choice name={`${uid}-family`} legend="What kind of role?" opts={ROLE_FAMILIES} value={roleFamily} onChange={setRoleFamily} />
      <label className="field">
        <span>Job title you are aiming for <span className="muted">(optional)</span></span>
        <input value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} maxLength={120} placeholder="Backend engineer, Account executive…" autoComplete="organization-title" />
      </label>
    </div>,
    <div key="level" className="pf-step">
      <Choice name={`${uid}-level`} legend="Which level?" opts={LEVELS} value={level} onChange={setLevel} />
      <label className="field pf-years">
        <span>Years of experience <span className="muted">(optional)</span></span>
        <input type="number" inputMode="numeric" min={0} max={50} value={years} onChange={(e) => setYears(e.target.value)} />
      </label>
    </div>,
    <div key="region" className="pf-step">
      <Choice name={`${uid}-region`} legend="Where are you applying?" opts={REGIONS} value={region} onChange={setRegion} />
      <label className="field">
        <span>Target companies <span className="muted">(optional, separate with commas)</span></span>
        <input value={companies} onChange={(e) => setCompanies(e.target.value)} maxLength={500} placeholder="Razorpay, Atlassian, Stripe" />
      </label>
    </div>,
  ];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!flat && step < 2) { if (stepOk[step]) setStep(step + 1); return; }
    if (missing.length) { setError(`Choose ${missing.join(", ")}.`); return; }
    const y = years.trim() === "" ? null : Math.min(50, Math.max(0, Math.round(Number(years))));
    const body: CareerProfile = {
      roleFamily: roleFamily as RoleFamily, roleTitle: roleTitle.trim(), level: level as CareerLevel, region: region as Region,
      yearsExperience: y === null || Number.isNaN(y) ? null : y,
      targetCompanies: [...new Set(companies.split(/[,\n]/).map((c) => c.trim()).filter(Boolean))].slice(0, 20),
    };
    setBusy(true); setError(""); setSaved(false);
    const r = await send<{ profile?: unknown }>("/api/profile", "PUT", body);
    setBusy(false);
    if (!r.ok) { setError(friendlyError(r.data.error, "Could not save. Try again.")); return; }
    setSaved(true);
    onSaved(readProfile(r.data.profile) ?? body);
  }

  return (
    <form className="pf-form" onSubmit={save} data-testid="profile-form" noValidate>
      {flat ? steps : (
        <>
          <p className="meta" aria-live="polite">Step {step + 1} of 3</p>
          <div className="pf-dots" aria-hidden="true">{[0, 1, 2].map((i) => <i key={i} data-on={i <= step || undefined} />)}</div>
          {steps[step]}
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {flat && saved && <p className="notice" role="status">Saved. Your interview loop now follows this profile.</p>}
      <div className="pf-actions">
        {!flat && step > 0 && <button type="button" className="btn" onClick={() => setStep(step - 1)}><ArrowLeft size={16} aria-hidden="true" /> Back</button>}
        {!flat && step === 0 && onSkip && <button type="button" className="btn ghost" onClick={onSkip}>Not now</button>}
        {!flat && step < 2 ? (
          <button type="submit" className="btn primary" disabled={!stepOk[step]}>Next <ArrowRight size={16} aria-hidden="true" /></button>
        ) : (
          <button type="submit" className="btn primary" data-testid="profile-save" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />} {flat ? "Save profile" : "Save and show my interview loop"}
          </button>
        )}
      </div>
    </form>
  );
}

/** Home dashboard card shown until a profile exists. */
export function ProfileSetup({ onSaved, onSkip }: { onSaved: (p: CareerProfile) => void; onSkip: () => void }) {
  return (
    <section className="dash-card dash-wide pf-setup" data-testid="profile-setup" aria-labelledby="pf-h">
      <h2 id="pf-h" className="dash-card-h"><Target size={18} aria-hidden="true" />Tell Primer what you&apos;re aiming for</h2>
      <p className="muted">Three quick answers. Primer uses them to show the interview rounds to expect and what each one is scored on.</p>
      <ProfileForm onSaved={onSaved} onSkip={onSkip} />
    </section>
  );
}
