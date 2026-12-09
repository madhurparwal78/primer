"use client";

// Types, response readers and small widgets shared by the profiles hub and its three steps.
// /api/platforms and /api/platform-profiles/** are owned by the backend module, so every response is coerced before rendering.
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { clean } from "@/components/text";

export type Platform = string;
export type Relevance = "core" | "useful" | "optional";
export type Kind = "text" | "long" | "list" | "roles" | "bool";
export interface Field { key: string; label: string; kind: Kind; max?: number; required: boolean }
export interface Rule { id: string; label: string; level: "fail" | "warn"; why: string; source: string }
/** A /api/platforms entry; fields, rules and steps are only in the /api/platforms/[id] view (empty until loaded). */
export interface PlatformInfo { id: string; name: string; url: string; category: string; why: string; relevance: Relevance; fields: Field[]; rules: Rule[]; steps: string[]; pdf: boolean }

export const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
export const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x).trim()).filter(Boolean) : []);
export const arr = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
export const humanize = (k: string) => k.replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

// Profile keys the backend stores at the top level; any other registry field lives in `extras`.
export const KIND_OF: Record<string, Kind> = { headline: "text", about: "long", location: "text", openToWork: "bool", experience: "roles", skills: "list" };

/** A registry FieldSpec {key, label, maxLen?, maxItems?, required?}. */
function readField(v: unknown): Field | null {
  const o = obj(v), key = s(o.key);
  if (!key) return null;
  const items = num(o.maxItems), len = num(o.maxLen);
  const kind = KIND_OF[key] ?? (items ? "list" : len && len > 300 ? "long" : "text");
  return { key, label: clean(s(o.label)) || humanize(key), kind, max: kind === "list" ? items : len, required: o.required === true };
}

export const REL: Relevance[] = ["core", "useful", "optional"];

export function readPlatform(v: unknown): PlatformInfo | null {
  const o = obj(v), id = s(o.id);
  if (!id) return null;
  const rel = s(o.relevance) as Relevance;
  return {
    id, name: clean(s(o.name)) || humanize(id), category: humanize(s(o.category)) || "Other", why: clean(s(o.whyItMatters)),
    url: /^https?:\/\//.test(s(o.url)) ? s(o.url) : "",
    relevance: REL.includes(rel) ? rel : "optional",
    fields: arr(o.fields).map(readField).filter((x): x is Field => !!x),
    rules: arr(o.rules).map((r) => ({ id: s(r.id), label: clean(s(r.label)), level: (s(r.level) === "fail" ? "fail" : "warn") as Rule["level"], why: clean(s(r.why)), source: s(r.source) })).filter((r) => r.label),
    // importSteps: [{format, steps}] in registry order; the first format is the one the upload box leads with.
    steps: strs(arr(o.importSteps)[0]?.steps).map(clean),
    pdf: strs(o.importFormats).some((f) => f.endsWith("pdf")),
  };
}

export interface Exp { title: string; company: string; dates: string; description: string }
export interface PlatformProfile {
  platform: Platform; headline: string; about: string; experience: Exp[]; skills: string[];
  location: string; openToWork: boolean | null; extras: Record<string, string>; updatedAt: string;
}
export type Status = "pass" | "warn" | "fail";
export interface Checks {
  score: number;
  items: { id: string; label: string; status: Status; why: string; fix: string }[];
  searchKeywords: { term: string; inProfile: boolean; where: string[] }[];
  consistency: { field: string; resume: string; profile: string; issue: string }[];
}
export interface Rewrite {
  headlines: string[]; about: string; experience: { index: number; before: string; after: string }[];
  skills: { add: string[]; reorder: string[] };
}

export function readPlatformProfile(v: unknown, platform: Platform): PlatformProfile {
  const o = obj(v);
  const extras: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(o.extras))) if (s(x) && !(k in KIND_OF)) extras[k] = s(x);
  return {
    platform, headline: s(o.headline), about: s(o.about), location: s(o.location), updatedAt: s(o.updatedAt),
    openToWork: typeof o.openToWork === "boolean" ? o.openToWork : null,
    experience: arr(o.experience).map((e) => ({ title: s(e.title), company: s(e.company), dates: s(e.dates), description: s(e.description) })),
    skills: strs(o.skills), extras,
  };
}
export const hasContent = (p: PlatformProfile) => !!(p.headline || p.about || p.experience.length || p.skills.length || Object.keys(p.extras).length);

export function readChecks(v: unknown): Checks {
  const o = obj(v);
  return {
    score: Math.round(Math.min(100, Math.max(0, Number(o.score) || 0))),
    items: arr(o.items).map((x, i) => {
      const st = s(x.status);
      return { id: s(x.id) || String(i), label: clean(s(x.label)), status: (st === "pass" || st === "fail" ? st : "warn") as Status, why: clean(s(x.why)), fix: clean(s(x.fix)) };
    }).filter((x) => x.label),
    searchKeywords: arr(o.searchKeywords).map((x) => ({ term: clean(s(x.term)), inProfile: x.inProfile === true, where: strs(x.where) })).filter((x) => x.term),
    consistency: arr(o.consistency).map((x) => ({ field: clean(s(x.field)), resume: clean(s(x.resume)), profile: clean(s(x.profile)), issue: clean(s(x.issue)) })).filter((x) => x.issue || x.field),
  };
}

export function readRewrite(v: unknown): Rewrite | null {
  const o = obj(v);
  if (!Object.keys(o).length) return null;
  const sk = obj(o.skills);
  const r: Rewrite = {
    headlines: strs(o.headlines).slice(0, 3), about: s(o.about).trim(),
    experience: arr(o.experience).map((x, i) => ({ index: typeof x.index === "number" ? x.index : i, before: s(x.before), after: s(x.after) })).filter((x) => x.after),
    skills: { add: strs(sk.add), reorder: strs(sk.reorder) },
  };
  return r.headlines.length || r.about || r.experience.length || r.skills.add.length || r.skills.reorder.length ? r : null;
}

export const base = (p: Platform) => `/api/platform-profiles/${encodeURIComponent(p)}`;
const ADDED = "primer.platforms.added";
// ponytail: added platforms live in this browser only; move to the server if people switch devices.
export const readAdded = (): string[] => { try { return strs(JSON.parse(localStorage.getItem(ADDED) ?? "[]")); } catch { return []; } };
export const remember = (id: string) => { try { const a = readAdded(); if (!a.includes(id)) localStorage.setItem(ADDED, JSON.stringify([...a, id])); } catch {} };

export function Count({ n, max }: { n: number; max?: number }) {
  if (!max) return null;
  return <small className="pp-count" data-over={n > max || undefined}>{n.toLocaleString()} / {max.toLocaleString()}</small>;
}

export function useJobGoals() {
  const [goals, setGoals] = useState<{ id: string; title: string }[] | null>(null);
  useEffect(() => {
    fetch("/api/goals").then((r) => (r.ok ? r.json() : null)).then((d: { goals?: { id: string; title: string; kind?: unknown; isJob?: unknown }[] } | null) => {
      setGoals((d?.goals ?? []).filter((g) => g.kind === "job" || g.kind === "interview" || g.isJob === true));
    }).catch(() => setGoals([]));
  }, []);
  return goals;
}

/** Lets the user aim checks or suggestions at one of their job goals instead of the target role from Settings. */
export function GoalPick({ goals, value, onChange, testid, label }: { goals: { id: string; title: string }[] | null; value: string; onChange: (v: string) => void; testid: string; label: string }) {
  if (!goals?.length) return null;
  return (
    <label className="field pp-goal"><span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
        <option value="">Your target role (from Settings)</option>
        {goals.map((g) => <option key={g.id} value={g.id}>Job goal: {clean(g.title)}</option>)}
      </select>
    </label>
  );
}

export function useCopy() {
  const [copied, setCopied] = useState("");
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(""), 2000); return () => clearTimeout(t); }, [copied]);
  const copy = (key: string, text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(key), () => setCopied(""));
  return { copied, copy };
}
export function CopyBtn({ k, text, c, label = "Copy" }: { k: string; text: string; c: ReturnType<typeof useCopy>; label?: string }) {
  return (
    <button type="button" className="btn" onClick={() => c.copy(k, text)} disabled={!text.trim()}>
      {c.copied === k ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {c.copied === k ? "Copied" : label}
    </button>
  );
}
