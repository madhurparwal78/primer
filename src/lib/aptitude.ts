// Deterministic aptitude practice (no LLM): every answer is computed, so it is always right. Seeded, so a stored test
// can be regenerated and a unit test can recompute every answer from `params`.

export type AptitudeKind =
  | "percentage" | "profit_loss" | "simple_interest" | "compound_interest" | "ratio" | "speed" | "time_work" | "average" | "number_series"
  | "letter_series" | "coding" | "blood_relation" | "direction";
export type AptitudeSection = "quant" | "logical";

export interface AptitudeQuestion {
  id: string;
  section: AptitudeSection;
  topic: string;                    // "Quantitative aptitude" | "Logical reasoning"
  kind: AptitudeKind;
  prompt: string;
  choices: string[];                // 4, one correct
  answerIndex: number;
  explanation: string;              // worked solution
  params: Record<string, number | string>;
}

export const QUANT: AptitudeKind[] = ["percentage", "profit_loss", "simple_interest", "compound_interest", "ratio", "speed", "time_work", "average", "number_series"];
export const LOGICAL: AptitudeKind[] = ["letter_series", "coding", "blood_relation", "direction"];
export const APTITUDE_TOPIC: Record<AptitudeSection, string> = { quant: "Quantitative aptitude", logical: "Logical reasoning" };

/** mulberry32: small, fast, good enough for question variety. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const int = (rng: Rng, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The answer plus distinct wrong options (common mistakes first, then near misses), shuffled. */
function options(rng: Rng, answer: string, wrong: string[], near: () => string): { choices: string[]; answerIndex: number } {
  const set = new Set([answer]);
  for (const w of wrong) if (set.size < 4) set.add(w);
  for (let i = 0; set.size < 4 && i < 50; i++) set.add(near());
  const choices = [...set];
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return { choices, answerIndex: choices.indexOf(answer) };
}
const numeric = (rng: Rng, ans: number, wrong: number[], fmt: (n: number) => string = String, spread = Math.max(2, Math.round(Math.abs(ans) * 0.15))) =>
  options(rng, fmt(ans), wrong.filter((w) => w !== ans && w > 0).map(fmt), () => {
    const d = int(rng, 1, spread) * (rng() < 0.5 ? -1 : 1);
    return fmt(ans + d > 0 ? ans + d : ans + Math.abs(d) + 1);
  });

type Built = Omit<AptitudeQuestion, "id" | "section" | "topic">;
const NAMES = ["Ravi", "Asha", "Kiran", "Meena", "Arjun", "Priya", "Vikram", "Neha", "Rahul", "Sneha"];
// Blood relations: unambiguous names per gender (no unisex names like Kiran), so "X is the father of Y" never names a woman.
export const MALE_NAMES = ["Ravi", "Arjun", "Vikram", "Rahul", "Amit", "Suresh"];
export const FEMALE_NAMES = ["Asha", "Meena", "Priya", "Neha", "Sneha", "Kavya"];
export const MALE_ROLES = new Set(["father", "brother", "son", "uncle", "husband", "grandfather", "nephew", "grandson"]);
const WORDS = ["CAT", "DOG", "SUN", "MAP", "PEN", "BOX", "CUP", "HAT", "KEY", "JAR", "BAT", "FAN"];

const BUILDERS: Record<AptitudeKind, (rng: Rng) => Built> = {
  percentage: (rng) => {
    const p = pick(rng, [5, 10, 12, 15, 20, 25, 30, 35, 40, 45, 60, 75]);
    const n = 20 * int(rng, 2, 40);
    const ans = (p * n) / 100;
    return {
      kind: "percentage", params: { p, n }, prompt: `What is ${p}% of ${n}?`,
      ...numeric(rng, ans, [(p * n) / 10, n - ans, ans + n / 10]),
      explanation: `${p}% of ${n} = ${p}/100 × ${n} = ${ans}.`,
    };
  },
  profit_loss: (rng) => {
    const cp = 20 * int(rng, 10, 100);
    const p = pick(rng, [5, 10, 15, 20, 25, 30, 40]);
    const profit = rng() < 0.6;
    const sp = (cp * (100 + (profit ? p : -p))) / 100;
    return {
      kind: "profit_loss", params: { cp, p, profit: profit ? "profit" : "loss" },
      prompt: `A shopkeeper buys an article for ${rupees(cp)} and sells it at a ${profit ? "profit" : "loss"} of ${p}%. What is the selling price?`,
      ...numeric(rng, sp, [(cp * (100 + (profit ? -p : p))) / 100, cp + p, (cp * p) / 100], rupees),
      explanation: `${profit ? "Profit" : "Loss"} = ${p}% of ${rupees(cp)} = ${rupees((cp * p) / 100)}. Selling price = ${rupees(cp)} ${profit ? "+" : "−"} ${rupees((cp * p) / 100)} = ${rupees(sp)}.`,
    };
  },
  simple_interest: (rng) => {
    const P = 100 * int(rng, 5, 100);
    const R = int(rng, 2, 12);
    const T = int(rng, 2, 6);
    const si = (P * R * T) / 100;
    return {
      kind: "simple_interest", params: { P, R, T },
      prompt: `Find the simple interest on ${rupees(P)} at ${R}% per annum for ${T} years.`,
      ...numeric(rng, si, [(P * R) / 100, P + si, (P * R * (T + 1)) / 100], rupees),
      explanation: `SI = P × R × T / 100 = ${P} × ${R} × ${T} / 100 = ${rupees(si)}.`,
    };
  },
  compound_interest: (rng) => {
    const P = 1000 * int(rng, 1, 20);
    const R = pick(rng, [10, 20]);
    const T = pick(rng, [2, 3]);
    const amount = Math.round(P * (1 + R / 100) ** T);
    const ci = amount - P;
    return {
      kind: "compound_interest", params: { P, R, T },
      prompt: `Find the compound interest on ${rupees(P)} at ${R}% per annum for ${T} years, compounded annually.`,
      ...numeric(rng, ci, [(P * R * T) / 100, amount, ci + (P * R) / 100], rupees),
      explanation: `Amount = P(1 + R/100)^T = ${P} × ${(1 + R / 100).toFixed(1)}^${T} = ${rupees(amount)}. CI = ${rupees(amount)} − ${rupees(P)} = ${rupees(ci)}.`,
    };
  },
  ratio: (rng) => {
    let a = int(rng, 1, 9);
    const b = int(rng, 1, 9);
    if (a === b) a = b + 1;
    const m = 10 * int(rng, 2, 50);
    const total = (a + b) * m;
    const [A, B] = [NAMES[int(rng, 0, 4)], NAMES[int(rng, 5, 9)]];
    return {
      kind: "ratio", params: { a, b, total },
      prompt: `${rupees(total)} is divided between ${A} and ${B} in the ratio ${a}:${b}. What is ${A}'s share?`,
      ...numeric(rng, a * m, [b * m, Math.round(total / a), total - b * m + m], rupees),
      explanation: `Total parts = ${a} + ${b} = ${a + b}. One part = ${rupees(total)} / ${a + b} = ${rupees(m)}. ${A}'s share = ${a} × ${rupees(m)} = ${rupees(a * m)}.`,
    };
  },
  speed: (rng) => {
    const v = 18 * int(rng, 2, 6); // km/h, a multiple of 18 so m/s is whole
    const ms = (v * 5) / 18;
    const t = int(rng, 6, 30);
    const L = ms * t;
    return {
      kind: "speed", params: { L, v },
      prompt: `A train ${L} m long runs at ${v} km/h. How many seconds does it take to pass a pole?`,
      ...numeric(rng, t, [Math.round(L / v), Math.round((L * 18) / (v * 5)) + 5, t * 2]),
      explanation: `${v} km/h = ${v} × 5/18 = ${ms} m/s. Time = length / speed = ${L} / ${ms} = ${t} s.`,
    };
  },
  time_work: (rng) => {
    const [a0, b0] = pick(rng, [[3, 6], [6, 12], [10, 15], [4, 12], [12, 24], [20, 30], [6, 3], [12, 4]] as const);
    const k = int(rng, 1, 3);
    const [a, b] = [a0 * k, b0 * k];
    const together = (a * b) / (a + b);
    const [A, B] = [NAMES[int(rng, 0, 4)], NAMES[int(rng, 5, 9)]];
    return {
      kind: "time_work", params: { a, b },
      prompt: `${A} can finish a job in ${a} days and ${B} in ${b} days. Working together, in how many days will they finish it?`,
      ...numeric(rng, together, [(a + b) / 2, Math.abs(a - b), a + b]),
      explanation: `In one day they do 1/${a} + 1/${b} = ${a + b}/${a * b} of the job, so together they need ${a * b}/${a + b} = ${together} days.`,
    };
  },
  average: (rng) => {
    const n = int(rng, 4, 6);
    const avg = int(rng, 15, 90);
    const devs = Array.from({ length: n - 1 }, () => int(rng, -12, 12));
    const xs = [...devs, -devs.reduce((s, d) => s + d, 0)].map((d) => avg + d);
    const sum = xs.reduce((s, x) => s + x, 0);
    return {
      kind: "average", params: { xs: xs.join(",") },
      prompt: `What is the average of ${xs.join(", ")}?`,
      ...numeric(rng, avg, [Math.round(sum / (n - 1)), Math.round(sum / (n + 1)), xs[Math.floor(n / 2)]]),
      explanation: `Sum = ${sum}; there are ${n} numbers, so the average is ${sum} / ${n} = ${avg}.`,
    };
  },
  number_series: (rng) => {
    const type = pick(rng, ["arith", "geo", "square", "diff"] as const);
    const s0 = int(rng, 2, 12);
    const d = int(rng, 2, 9);
    const r = int(rng, 2, 3);
    const term = (i: number) =>
      type === "arith" ? s0 + d * i : type === "geo" ? s0 * r ** i : type === "square" ? (i + s0) ** 2 + d : s0 + (d * i * (i + 1)) / 2;
    const shown = [0, 1, 2, 3, 4].map(term);
    const ans = term(5);
    const rule = type === "arith" ? `add ${d} each time` : type === "geo" ? `multiply by ${r} each time`
      : type === "square" ? `n² + ${d} for n = ${s0}, ${s0 + 1}, …` : `the differences grow by ${d} (${d}, ${2 * d}, ${3 * d}, …)`;
    const diff = shown[4] - shown[3];
    return {
      kind: "number_series", params: { type, s0, d, r },
      prompt: `Find the next number in the series: ${shown.join(", ")}, ?`,
      ...numeric(rng, ans, [shown[4] + diff, shown[4] + diff + 1, ans + d]),
      explanation: `Rule: ${rule}. The next term is ${ans}.`,
    };
  },
  letter_series: (rng) => {
    const step = int(rng, 2, 4);
    const start = int(rng, 0, 25 - 5 * step);
    const shown = [0, 1, 2, 3].map((i) => LETTERS[start + i * step]);
    const ans = LETTERS[start + 4 * step];
    const near = () => LETTERS[Math.min(25, Math.max(0, start + 4 * step + int(rng, -3, 3)))];
    return {
      kind: "letter_series", params: { start, step },
      prompt: `Which letter comes next: ${shown.join(", ")}, ?`,
      ...options(rng, ans, [LETTERS[start + 4 * step - 1], LETTERS[Math.min(25, start + 4 * step + 1)], LETTERS[start + 3 * step + 1]], near),
      explanation: `Each letter moves ${step} places forward in the alphabet: ${shown.join(" → ")} → ${ans}.`,
    };
  },
  coding: (rng) => {
    const s = int(rng, 1, 3);
    const enc = (w: string, k: number) => [...w].map((c) => LETTERS[(LETTERS.indexOf(c) + k + 26) % 26]).join("");
    const example = pick(rng, WORDS);
    const word = pick(rng, WORDS.filter((w) => w !== example));
    const ans = enc(word, s);
    const near = () => enc(word, int(rng, 1, 5));
    return {
      kind: "coding", params: { example, word, s },
      prompt: `In a certain code, ${example} is written as ${enc(example, s)}. How is ${word} written in that code?`,
      ...options(rng, ans, [enc(word, s + 1), enc(word, -s), [...ans].reverse().join("")], near),
      explanation: `Each letter is shifted ${s} place${s > 1 ? "s" : ""} forward (${example[0]} → ${enc(example[0], s)}). So ${word} → ${ans}.`,
    };
  },
  blood_relation: (rng) => {
    // X r1 Y; Y r2 Z ⇒ X is ? of Z. Each pattern: [r1, r2, answer], each as (X male, X female).
    const patterns = [
      [["father", "mother"], ["sister", "sister"], ["father", "mother"]],
      [["brother", "sister"], ["father", "father"], ["uncle", "aunt"]],
      [["son", "daughter"], ["brother", "brother"], ["nephew", "niece"]],
      [["father", "mother"], ["mother", "mother"], ["grandfather", "grandmother"]],
      [["son", "daughter"], ["son", "son"], ["grandson", "granddaughter"]],
      [["husband", "wife"], ["mother", "father"], ["father", "mother"]],
    ] as const;
    const i = int(rng, 0, patterns.length - 1);
    const g = rng() < 0.5 ? 0 : 1;
    const [r1, r2, ans] = patterns[i];
    // Names match the roles: X's gender is g, Y's follows from Y's role to Z; Z (not gendered by the puzzle) is anyone else.
    const named = (male: boolean, not: string[]) => pick(rng, (male ? MALE_NAMES : FEMALE_NAMES).filter((n) => !not.includes(n)));
    const X = named(g === 0, []);
    const Y = named(MALE_ROLES.has(r2[g]), [X]);
    const Z = named(rng() < 0.5, [X, Y]);
    const answer = ans[g];
    const pool = ["father", "mother", "uncle", "aunt", "brother", "sister", "grandfather", "grandmother", "nephew", "niece", "son", "daughter", "cousin", "grandson", "granddaughter"];
    return {
      kind: "blood_relation", params: { pattern: i, g },
      prompt: `${X} is the ${r1[g]} of ${Y}. ${Y} is the ${r2[g]} of ${Z}. How is ${X} related to ${Z}?`,
      ...options(rng, answer, [ans[1 - g], r1[g], "cousin"].filter((x) => x !== answer), () => pick(rng, pool)),
      explanation: `${Y} is the ${r2[g]} of ${Z}, and ${X} is ${Y}'s ${r1[g]}, so ${X} is ${Z}'s ${answer}.`,
    };
  },
  direction: (rng) => {
    const [p, q, h] = pick(rng, [[3, 4, 5], [6, 8, 10], [5, 12, 13], [8, 15, 17], [9, 12, 15]] as const);
    const extra = int(rng, 1, 6);
    // legs: a forward, turn right, b, turn right, c (a − c = p, b = q) ⇒ distance √(p² + q²) = h
    const [a, b, c] = [p + extra, q, extra];
    const dirs = ["North", "East", "South", "West"];
    const d0 = int(rng, 0, 3);
    return {
      kind: "direction", params: { a, b, c, d0 },
      prompt: `A man walks ${a} km ${dirs[d0]}, turns right and walks ${b} km, then turns right again and walks ${c} km. How far is he from his starting point?`,
      ...numeric(rng, h, [a + b + c, a + b - c, p + q], (n) => `${n} km`),
      explanation: `Net movement: ${a} − ${c} = ${p} km ${dirs[d0]} and ${b} km ${dirs[(d0 + 1) % 4]}. Distance = √(${p}² + ${q}²) = √${p * p + q * q} = ${h} km.`,
    };
  },
};

/** `count` questions, kinds rotated (quant, logical or both alternately), parameters from `seed`. Pure. */
export function generateAptitude(seed: number, count: number, section?: AptitudeSection): AptitudeQuestion[] {
  const rng = seededRng(seed);
  const kinds = section === "quant" ? QUANT : section === "logical" ? LOGICAL : QUANT.flatMap((k, i) => [k, LOGICAL[i % LOGICAL.length]]);
  const offset = Math.floor(rng() * kinds.length);
  return Array.from({ length: count }, (_, i) => {
    const kind = kinds[(offset + i) % kinds.length];
    const sec: AptitudeSection = QUANT.includes(kind) ? "quant" : "logical";
    return { id: `apt-${seed}-${i}`, section: sec, topic: APTITUDE_TOPIC[sec], ...BUILDERS[kind](rng) };
  });
}
