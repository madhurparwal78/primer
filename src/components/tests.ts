// Client side of timed tests. The API is owned by another module, so attempts are coerced before rendering.
import { pct } from "@/components/dashboard";

export type SelfRating = "got_it" | "partly" | "missed";
export interface TQ {
  id: string; kind: "mcq" | "open"; topic: string; prompt: string; choices: string[];
  // Revealed after submit:
  answerIndex: number | null; explanation: string; outline: string[];
  // What the user sent, when the API echoes it:
  choiceIndex: number | null; selfRating: SelfRating | null; correct: boolean | null;
}
export interface Attempt {
  id: string; goalId: string; kind: string; title: string; questions: TQ[]; questionCount: number;
  durationSec: number; startedAt: string; submittedAt: string | null;
  score: number | null; perTopic: { topic: string; pct: number; label: string }[]; overtime: boolean;
}

const s = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((e): e is string => typeof e === "string" && !!e.trim()) : []);
const RATINGS: SelfRating[] = ["got_it", "partly", "missed"];

function readQ(v: unknown, answers: Map<string, Record<string, unknown>>): TQ | null {
  const o = obj(v);
  const id = s(o.id) || s(o.questionId);
  const prompt = s(o.prompt) || s(o.question);
  if (!id || !prompt) return null;
  const choices = strs(o.choices ?? o.options);
  const a = answers.get(id) ?? o;
  const ai = num(o.answerIndex);
  const ci = num(a.choiceIndex);
  return {
    id, prompt, topic: s(o.topic), choices,
    kind: o.kind === "open" || o.type === "open" || choices.length < 2 ? "open" : "mcq",
    answerIndex: ai !== null && ai >= 0 && ai < choices.length ? ai : null,
    explanation: s(o.explanation), outline: strs(o.outline ?? o.answerOutline),
    choiceIndex: ci !== null && ci >= 0 ? ci : null,
    selfRating: RATINGS.includes(a.selfRating as SelfRating) ? (a.selfRating as SelfRating) : null,
    correct: typeof a.correct === "boolean" ? a.correct : typeof a.credit === "number" ? a.credit >= 1 : null,
  };
}

/** Accepts {attempt, score, perTopic, overtime} or a bare attempt. */
export function readAttempt(v: unknown): Attempt | null {
  const outer = obj(v);
  const o = outer.attempt ? { ...outer, ...obj(outer.attempt) } : outer;
  if (!s(o.id)) return null;
  const answers = new Map((Array.isArray(o.answers) ? o.answers : []).map(obj).filter((a) => s(a.questionId)).map((a) => [s(a.questionId), a]));
  const pt: Record<string, unknown>[] = Array.isArray(o.perTopic) ? o.perTopic.map(obj)
    : Object.entries(obj(o.perTopic)).map(([topic, x]) => ({ topic, ...(typeof x === "number" ? { score: x } : obj(x)) }));
  const score = num(o.score);
  return {
    id: s(o.id), goalId: s(o.goalId), kind: s(o.kind), title: s(o.title),
    questions: (Array.isArray(o.questions) ? o.questions : []).map((q) => readQ(q, answers)).filter((q): q is TQ => !!q),
    questionCount: num(o.questionCount) ?? (Array.isArray(o.questions) ? o.questions.length : 0),
    durationSec: num(o.durationSec) ?? (num(o.durationMin) ?? 0) * 60,
    startedAt: s(o.startedAt), submittedAt: s(o.submittedAt) || null,
    score: score === null ? null : pct(score),
    perTopic: pt.filter((t) => s(t.topic)).map((t) => {
      const c = num(t.correct), tot = num(t.total);
      const p = tot ? Math.round(((c ?? 0) / tot) * 100) : pct(t.score ?? t.pct ?? t.mastery);
      return { topic: s(t.topic), pct: p, label: tot ? `${Math.round((c ?? 0) * 10) / 10} of ${tot}` : `${p}%` };
    }),
    overtime: o.overtime === true,
  };
}

export const clock = (sec: number) => {
  const v = Math.max(0, Math.ceil(sec));
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), r = v % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(r).padStart(2, "0")}`;
};
