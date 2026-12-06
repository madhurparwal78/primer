/** "1 card", "3 cards", "1 new discussion". Irregular plurals can be passed explicitly. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// API errors are meant to be human sentences; anything that looks like a stack, a validator dump or a code is replaced.
export function friendlyError(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (!s || s.length > 160 || /[\n✖]|Error:|ECONN|stack|\bat\s+\S+\s+\(|^\{|^\[|zod|invalid_type|undefined|null/i.test(s)) return fallback;
  return s;
}
