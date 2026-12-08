// Google's XYZ formula: "Accomplished [X] as measured by [Y], by doing [Z]". Deterministic checks only; nothing is rewritten.

export type BulletLabel = "Weak" | "Good" | "Strong";
export interface BulletScore { result: boolean; measure: boolean; method: boolean; label: BulletLabel; hint: string | null }

const RESULT = /\b(increas|reduc|cut|improv|grew|grow|boost|sav|rais|lower|decreas|accelerat|achiev|deliver|drove|driv|generat|eliminat|doubl|tripl|halv|shorten|expand|won|win|exceed|surpass|outperform|prevent|recover|convert|retain|minimi|maximi|optimi|streamlin|resolv)\w*|\b(sped up|speed up|resulting in|leading to|so that)\b/i;
const MEASURE = /\d|%|[$€£₹¥]|\b(one|two|three|four|five|six|seven|eight|nine|ten|twelve|dozen|hundreds?|thousands?|millions?|billions?|double|twice|half)\b/i;
const METHOD = /\b(by|using|with|through|via|leveraging)\s+(?!\d)[a-z]/i;   // "by 40%" is a measure, not a method

const IRREGULAR: Record<string, string> = {
  built: "building", made: "making", wrote: "writing", led: "leading", ran: "running", set: "setting", won: "winning",
  grew: "growing", drove: "driving", took: "taking", gave: "giving", got: "getting", began: "beginning", taught: "teaching",
  brought: "bringing", sold: "selling", found: "finding", kept: "keeping", held: "holding",
};
/** "Built a chatbot" -> "building a chatbot": the bullet's own words as the [Z] part of the template. */
export function asMethod(text: string): string {
  const t = text.trim().replace(/[.;]+$/, "");
  const [first = "", ...rest] = t.split(/\s+/);
  const w = first.toLowerCase();
  const verb = IRREGULAR[w] || (/[a-z]{3,}ed$/.test(w) ? w.slice(0, -2) + "ing" : "");
  return verb ? [verb, ...rest].join(" ") : t.charAt(0).toLowerCase() + t.slice(1);
}

/** Score one bullet. Empty text returns null (nothing to coach yet). */
export function scoreBullet(text: string): BulletScore | null {
  const t = text.trim();
  if (!t) return null;
  const result = RESULT.test(t), measure = MEASURE.test(t), method = METHOD.test(t);
  const n = Number(result) + Number(measure) + Number(method);
  const label: BulletLabel = n === 3 ? "Strong" : n === 2 ? "Good" : "Weak";
  const hint = label === "Weak" ? `Try: Accomplished [result] as measured by [number], by ${asMethod(t)}.` : null;
  return { result, measure, method, label, hint };
}
