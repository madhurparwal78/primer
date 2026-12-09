// Google's XYZ formula: "Accomplished [X] as measured by [Y], by doing [Z]". Deterministic checks only; nothing is rewritten.

export type BulletLabel = "Weak" | "Good" | "Strong";
export interface BulletScore { result: boolean; measure: boolean; method: boolean; label: BulletLabel; hint: string | null }

const RESULT = /\b(increas|reduc|cut|improv|grew|grow|boost|sav|rais|lower|decreas|accelerat|achiev|deliver|drove|driv|generat|eliminat|doubl|tripl|halv|shorten|expand|won|win|exceed|surpass|outperform|prevent|recover|convert|retain|minimi|maximi|optimi|streamlin|resolv)\w*|\b(sped up|speed up|resulting in|leading to|so that)\b/i;
const MEASURE = /\d|%|[$€£₹¥]|\b(one|two|three|four|five|six|seven|eight|nine|ten|twelve|dozen|hundreds?|thousands?|millions?|billions?|double|twice|half)\b/i;
const METHOD = /\b(by|using|with|through|via|leveraging)\s+(?!\d)[a-z]/i;   // "by 40%" is a measure, not a method
// "in Python (scikit-learn, pandas)", "with SQL", "on AWS": a named tool (capitalised, not a month) or a parenthesised list.
const TOOL = /\b(in|on|using|with|via)\s+(\((?!\d)|(?!(?:January|February|March|April|May|June|July|August|September|October|November|December|Q[1-4])\b)[A-Z][\w.+#-]*)/;

const IRREGULAR: Record<string, string> = {
  built: "building", made: "making", wrote: "writing", led: "leading", ran: "running", set: "setting", won: "winning",
  grew: "growing", drove: "driving", took: "taking", gave: "giving", got: "getting", began: "beginning", taught: "teaching",
  brought: "bringing", sold: "selling", found: "finding", kept: "keeping", held: "holding", did: "doing", went: "going",
  saw: "seeing", spoke: "speaking", chose: "choosing", shipped: "shipping", cut: "cutting", put: "putting", met: "meeting",
};
// Job-description openers that aren't actions: "Responsible for working with…" -> "working with…".
const FILLER = /^(?:was |were )?(?:responsible for|in charge of|tasked with|involved in|participated in|worked on|helped(?: to)?|assisted (?:in|with)|duties included)\s+/i;

/** Past-tense verb -> gerund ("analysed" -> "analysing", "studied" -> "studying", "led" -> "leading"); else null. */
export function gerund(word: string): string | null {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (/^[a-z]{2,}ied$/.test(w)) return `${w.slice(0, -3)}ying`;
  if (/^[a-z]{2,}eed$/.test(w)) return `${w.slice(0, -1)}ing`; // agreed -> agreeing
  if (/^[a-z]{2,}ed$/.test(w) && w !== "need") return `${w.slice(0, -2)}ing`; // cleaned -> cleaning, planned -> planning, created -> creating
  return null;
}

/** "Built a chatbot" -> "building a chatbot": the bullet's own words as the [Z] part of the template. Coordinated verbs too. */
export function asMethod(text: string): string {
  const t = text.trim().replace(/[.;]+$/, "").replace(FILLER, "");
  const words = t.split(/\s+/);
  const out = words.map((word, i) => {
    const clauseStart = i === 0 || /^(and|or)$/i.test(words[i - 1]) || /,$/.test(words[i - 1]);
    const g = clauseStart ? gerund(word.replace(/[,;]$/, "")) : null;
    return g ? g + (word.match(/[,;]$/)?.[0] ?? "") : word;
  });
  if (/^[A-Z][a-z]/.test(out[0])) out[0] = out[0].charAt(0).toLowerCase() + out[0].slice(1);
  return out.join(" ");
}

/** Score one bullet. Empty text returns null (nothing to coach yet). */
export function scoreBullet(text: string): BulletScore | null {
  const t = text.trim();
  if (!t) return null;
  const result = RESULT.test(t), measure = MEASURE.test(t), method = METHOD.test(t) || TOOL.test(t);
  const n = Number(result) + Number(measure) + Number(method);
  const label: BulletLabel = n === 3 ? "Strong" : n === 2 ? "Good" : "Weak";
  const hint = label === "Weak" ? `Try: Accomplished [result] as measured by [number], by ${asMethod(t)}.` : null;
  return { result, measure, method, label, hint };
}
