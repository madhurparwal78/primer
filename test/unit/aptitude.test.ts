import { describe, it, expect } from "vitest";
import { generateAptitude, LOGICAL, QUANT, type AptitudeQuestion } from "@/lib/aptitude";

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Independent solvers: recompute each answer from the question's params (never from the generator's own code path).
function solve(x: AptitudeQuestion): string {
  const p = x.params as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (x.kind) {
    case "percentage": return String((p.p / 100) * p.n);
    case "profit_loss": return rupees(Math.round(p.cp * (1 + (p.profit === "profit" ? p.p : -p.p) / 100)));
    case "simple_interest": return rupees((p.P * p.R * p.T) / 100);
    case "compound_interest": {
      let amt = p.P;
      for (let y = 0; y < p.T; y++) amt += (amt * p.R) / 100;
      return rupees(Math.round(amt - p.P));
    }
    case "ratio": return rupees((p.total * p.a) / (p.a + p.b));
    case "speed": return String(p.L / (p.v * 1000 / 3600));
    case "time_work": return String(Math.round(1 / (1 / p.a + 1 / p.b) * 1e9) / 1e9);
    case "average": {
      const xs = String(p.xs).split(",").map(Number);
      return String(xs.reduce((s, v) => s + v, 0) / xs.length);
    }
    case "number_series": {
      const t = (i: number) => p.type === "arith" ? p.s0 + p.d * i : p.type === "geo" ? p.s0 * p.r ** i : p.type === "square" ? (p.s0 + i) ** 2 + p.d
        : Array.from({ length: i }, (_, k) => p.d * (k + 1)).reduce((s, v) => s + v, p.s0);
      expect(x.prompt).toContain([0, 1, 2, 3, 4].map(t).join(", "));
      return String(t(5));
    }
    case "letter_series": return A[p.start + 4 * p.step];
    case "coding": return [...String(p.word)].map((c) => A[(A.indexOf(c) + p.s) % 26]).join("");
    case "blood_relation": {
      // Walk a tiny family model: generation offset of X relative to Z, and whether the line is direct.
      const step: Record<string, { gen: number; side: boolean }> = {
        father: { gen: 1, side: false }, mother: { gen: 1, side: false }, son: { gen: -1, side: false }, daughter: { gen: -1, side: false },
        brother: { gen: 0, side: true }, sister: { gen: 0, side: true }, husband: { gen: 0, side: false }, wife: { gen: 0, side: false },
      };
      const m = x.prompt.match(/is the (\w+) of \w+\. \w+ is the (\w+) of/)!;
      const [r1, r2] = [m[1], m[2]];
      const gen = step[r1].gen + step[r2].gen;
      const male = ["father", "brother", "son", "husband"].includes(r1);
      const spouse = r1 === "husband" || r1 === "wife";
      const collateral = step[r1].side && step[r2].gen === 1; // a parent's sibling
      const viaSibling = step[r2].side && step[r1].gen === -1; // a sibling's child
      const name = spouse ? (male ? "father" : "mother")
        : collateral ? (male ? "uncle" : "aunt")
        : viaSibling ? (male ? "nephew" : "niece")
        : gen === 2 ? (male ? "grandfather" : "grandmother")
        : gen === -2 ? (male ? "grandson" : "granddaughter")
        : gen === 1 ? (male ? "father" : "mother") : "?";
      return name;
    }
    case "direction": {
      const v = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // N, E, S, W
      let [px, py, d] = [0, 0, p.d0];
      for (const [i, len] of [p.a, p.b, p.c].entries()) {
        if (i) d = (d + 1) % 4; // turn right
        px += v[d][0] * len;
        py += v[d][1] * len;
      }
      return `${Math.hypot(px, py)} km`;
    }
  }
}

describe("aptitude generator (deterministic, no LLM)", () => {
  const all = [1, 2, 3, 42, 777, 2026, 99991].flatMap((seed) => [
    ...generateAptitude(seed, 40), ...generateAptitude(seed, 20, "quant"), ...generateAptitude(seed, 20, "logical"),
  ]);

  it("every answer is right: recomputed independently from the params", () => {
    for (const x of all) expect(x.choices[x.answerIndex], `${x.kind}: ${x.prompt}`).toBe(solve(x));
  });

  it("4 distinct options, a worked explanation, every kind covered", () => {
    for (const x of all) {
      expect(new Set(x.choices).size, x.prompt).toBe(4);
      expect(x.answerIndex).toBeGreaterThanOrEqual(0);
      expect(x.explanation.length).toBeGreaterThan(20);
      expect(x.explanation).toContain(x.choices[x.answerIndex].replace(" km", ""));
    }
    expect(new Set(all.map((x) => x.kind))).toEqual(new Set([...QUANT, ...LOGICAL]));
  });

  it("seeded: same seed → same questions; different seeds vary; sections are respected", () => {
    expect(generateAptitude(7, 10)).toEqual(generateAptitude(7, 10));
    expect(generateAptitude(7, 10).map((x) => x.prompt)).not.toEqual(generateAptitude(8, 10).map((x) => x.prompt));
    expect(generateAptitude(5, 12, "quant").every((x) => x.section === "quant" && x.topic === "Quantitative aptitude")).toBe(true);
    expect(generateAptitude(5, 12, "logical").every((x) => x.section === "logical" && x.topic === "Logical reasoning")).toBe(true);
    expect(new Set(generateAptitude(5, 30).map((x) => x.id)).size).toBe(30);
  });
});

describe("blood relations: names match role genders (QA)", () => {
  it("every name in a male role is male and every name in a female role is female, across seeds", async () => {
    const { FEMALE_NAMES, MALE_NAMES, MALE_ROLES } = await import("@/lib/aptitude");
    let checked = 0;
    for (let seed = 1; seed <= 300; seed++) {
      for (const x of generateAptitude(seed, 13, "logical").filter((y) => y.kind === "blood_relation")) {
        const m = x.prompt.match(/^(\w+) is the (\w+) of (\w+)\. (\w+) is the (\w+) of (\w+)\./)!;
        const [, X, r1, Y, Y2, r2] = m;
        expect(Y2).toBe(Y);
        const gender = (role: string) => (MALE_ROLES.has(role) ? MALE_NAMES : FEMALE_NAMES);
        expect(gender(r1), x.prompt).toContain(X);
        expect(gender(r2), x.prompt).toContain(Y);
        expect(new Set([X, Y, m[6]]).size).toBe(3);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
});
