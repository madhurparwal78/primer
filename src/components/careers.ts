// Client helpers for interview prep, resume tailoring and the job tracker. The API is owned by another module, so
// everything it returns is coerced into the shared types before rendering.
import type { ApplicationStatus, InterviewQuestion, JobApplication, Level, QuestionCategory, TailorResult } from "@/lib/types";

export const CATEGORIES: { value: QuestionCategory; label: string }[] = [
  { value: "technical", label: "Technical" },
  { value: "system_design", label: "System design" },
  { value: "behavioral", label: "Behavioral" },
  { value: "resume", label: "From your resume" },
  { value: "role", label: "Role" },
];
export const categoryLabel = (c: string) => CATEGORIES.find((x) => x.value === c)?.label ?? "Question";

export const STATUSES: { value: ApplicationStatus; label: string }[] = [
  { value: "saved", label: "Saved" },
  { value: "applied", label: "Applied" },
  { value: "interviewing", label: "Interviewing" },
  { value: "offer", label: "Offer" },
  { value: "rejected", label: "Closed" },
];

const s = (x: unknown) => (typeof x === "string" ? x : "");
const strs = (x: unknown, max = 12) => (Array.isArray(x) ? x.filter((e): e is string => typeof e === "string" && !!e.trim()).slice(0, max) : []);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});

export function readQuestion(v: unknown): InterviewQuestion | null {
  const o = obj(v);
  if (!s(o.id) || !s(o.question)) return null;
  const cat = CATEGORIES.some((c) => c.value === o.category) ? (o.category as QuestionCategory) : "role";
  const lvl: Level = o.difficulty === "advanced" || o.difficulty === "intermediate" ? o.difficulty : "beginner";
  return {
    id: s(o.id), category: cat, topic: s(o.topic), question: s(o.question),
    lookingFor: strs(o.lookingFor, 6), answerOutline: strs(o.answerOutline, 8), followUps: strs(o.followUps, 4), difficulty: lvl,
    sources: (Array.isArray(o.sources) ? o.sources : []).map(obj).filter((x) => /^https?:\/\//.test(s(x.url))).map((x) => ({ title: s(x.title) || s(x.url), url: s(x.url) })),
  };
}
export const readQuestions = (v: unknown) => (Array.isArray(v) ? v.map(readQuestion).filter((q): q is InterviewQuestion => !!q) : []);

export type Keyword = { term: string; priority: number; inResume: boolean };
export type TailorV2 = TailorResult & { keywords: Keyword[]; skillsSection: { functional: string[]; technical: string[] } | null };
export const PLACEHOLDER = "[add metric]";

const tidy = (x: unknown) => s(x).replace(/[ \t]{2,}/g, " ").replace(/ +([.,;:])/g, "$1").trim();

export function readTailor(v: unknown): TailorV2 | null {
  const o = obj(v);
  if (!("scoreBefore" in o)) return null;
  const sum = obj(o.summary);
  return {
    scoreBefore: Math.round(Math.min(100, Math.max(0, num(o.scoreBefore)))),
    scoreAfter: Math.round(Math.min(100, Math.max(0, num(o.scoreAfter)))),
    missingKeywords: strs(o.missingKeywords, 30),
    summary: tidy(sum.after) ? { before: tidy(sum.before), after: tidy(sum.after) } : null,
    bullets: (Array.isArray(o.bullets) ? o.bullets : []).map(obj).filter((b) => s(b.after)).map((b) => ({
      section: b.section === "projects" ? "projects" : "experience", entry: num(b.entry), index: num(b.index),
      before: tidy(b.before), after: tidy(b.after), reason: tidy(b.reason), keywordsAdded: strs(b.keywordsAdded, 8),
    })),
    skillsToAdd: strs(o.skillsToAdd, 30),
    gaps: strs(o.gaps, 20),
    keywords: (Array.isArray(o.keywords) ? o.keywords : []).map(obj).filter((k) => s(k.term))
      .map((k, i) => ({ term: s(k.term), priority: num(k.priority) || i + 1, inResume: k.inResume === true }))
      .sort((a, b) => a.priority - b.priority).slice(0, 15),
    skillsSection: o.skillsSection && typeof o.skillsSection === "object"
      ? { functional: strs(obj(o.skillsSection).functional, 20), technical: strs(obj(o.skillsSection).technical, 30) } : null,
  };
}

export function readApplication(v: unknown): JobApplication | null {
  const o = obj(v);
  if (!s(o.id)) return null;
  return {
    id: s(o.id), company: s(o.company), role: s(o.role), url: s(o.url) || null,
    status: STATUSES.some((x) => x.value === o.status) ? (o.status as ApplicationStatus) : "saved",
    notes: s(o.notes), goalId: s(o.goalId) || null, resumeVersionId: s(o.resumeVersionId) || null, updatedAt: s(o.updatedAt),
    appliedAt: s(o.appliedAt) || null, listingId: s(o.listingId) || null, interviewAt: s(o.interviewAt) || null, followUpAt: s(o.followUpAt) || null,
  };
}

/** Goal kind from the API; older rows only carry isJob. */
export const goalKind = (g: { kind?: unknown; isJob?: unknown }): "learn" | "job" | "interview" =>
  g.kind === "interview" || g.kind === "job" || g.kind === "learn" ? g.kind : g.isJob === true ? "job" : "learn";

/** POST/PATCH JSON; resolves to {ok, status, data} and never throws. */
export async function send<T = Record<string, unknown>>(url: string, method: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> {
  try {
    const r = await fetch(url, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { ok: r.ok, status: r.status, data: (await r.json().catch(() => ({}))) as T & { error?: string } };
  } catch {
    return { ok: false, status: 0, data: { error: "Could not reach the server." } as T & { error?: string } };
  }
}

/** A learning goal for one resume gap (POST /api/goals). */
export const learnGoal = (gap: string) =>
  send<{ id?: string }>("/api/goals", "POST", {
    title: `Learn ${gap}`.slice(0, 200), level: "beginner", minutesPerDay: 15,
    formats: ["article", "video", "paper", "news", "resource"], autoResearch: true,
  });
