/** "1 card", "3 cards", "1 new discussion". Irregular plurals can be passed explicitly. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** 1536 -> "1.5 KB". Binary units, labelled the way people read them. */
export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

// API errors are meant to be human sentences; anything that looks like a stack, a validator dump or a code is replaced.
export function friendlyError(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (!s || s.length > 160 || /[\n✖]|Error:|ECONN|stack|\bat\s+\S+\s+\(|^\{|^\[|zod|invalid_type|undefined|null/i.test(s)) return fallback;
  return s;
}
