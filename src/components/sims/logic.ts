// Pure, deterministic simulations behind the "Predict, then run" cards. Every answer is computed here, never stored.

/** FNV-1a 32-bit plus the murmur3 finalizer: stable across runs and browsers. Plain FNV clusters near-identical names
 * like "server-4#7", which skewed the ring's arcs, so the final mix is needed. */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
const RING = 2 ** 32;

export interface HashKey { key: string; pos: number; naiveBefore: number; naiveAfter: number; ringBefore: number; ringAfter: number }
export interface HashResult {
  keys: HashKey[];
  /** Virtual node positions (0..1) per server; the last server is the one added. */
  vnodes: { server: number; pos: number }[];
  naiveMoved: number; ringMoved: number; naivePct: number; ringPct: number;
}

/** Owner of `h` on a sorted ring: the first virtual node clockwise at or after it, wrapping to the start. */
function owner(ring: { h: number; server: number }[], h: number): number {
  let lo = 0, hi = ring.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ring[mid].h < h) lo = mid + 1; else hi = mid; }
  return ring[lo === ring.length ? 0 : lo].server;
}
const buildRing = (servers: number, vnodes: number) => {
  const ring: { h: number; server: number }[] = [];
  for (let s = 0; s < servers; s++) for (let v = 0; v < vnodes; v++) ring.push({ h: fnv1a(`server-${s}#${v}`), server: s });
  return ring.sort((a, b) => a.h - b.h);
};

/** K keys over N servers, then one server added: how many keys change server under hash mod N vs a ring with virtual nodes. */
export function consistentHashing(k: number, n: number, vnodes = 100): HashResult {
  const before = buildRing(n, vnodes);
  const after = buildRing(n + 1, vnodes);
  const keys: HashKey[] = [];
  let naiveMoved = 0, ringMoved = 0;
  for (let i = 0; i < k; i++) {
    const key = `key-${i}`;
    const h = fnv1a(key);
    const x: HashKey = { key, pos: h / RING, naiveBefore: h % n, naiveAfter: h % (n + 1), ringBefore: owner(before, h), ringAfter: owner(after, h) };
    if (x.naiveBefore !== x.naiveAfter) naiveMoved++;
    if (x.ringBefore !== x.ringAfter) ringMoved++;
    keys.push(x);
  }
  const pct = (m: number) => (k ? Math.round((m / k) * 1000) / 10 : 0);
  return { keys, vnodes: after.map((v) => ({ server: v.server, pos: v.h / RING })), naiveMoved, ringMoved, naivePct: pct(naiveMoved), ringPct: pct(ringMoved) };
}

export interface BucketStep { t: number; before: number; after: number; accepted: boolean }
export interface BucketResult { steps: BucketStep[]; allowed: number; rejected: number }

/**
 * Token bucket that starts full. `requests` arrive `gapMs` apart starting at t=0; each takes one token if a whole one is there.
 * Tokens are counted in thousandths so refill never drifts with floating point.
 */
export function tokenBucket(capacity: number, refillPerSec: number, requests: number, gapMs: number): BucketResult {
  const cap = capacity * 1000;
  let milli = cap, last = 0, allowed = 0;
  const steps: BucketStep[] = [];
  for (let i = 0; i < requests; i++) {
    const t = i * gapMs;
    milli = Math.min(cap, milli + refillPerSec * (t - last));
    last = t;
    const before = milli / 1000;
    const accepted = milli >= 1000;
    if (accepted) { milli -= 1000; allowed++; }
    steps.push({ t, before, after: milli / 1000, accepted });
  }
  return { steps, allowed, rejected: requests - allowed };
}

export interface LruStep { key: string; hit: boolean; evicted: string | null; cache: string[] }
export interface LruResult { steps: LruStep[]; hits: number; misses: number }

/** LRU cache of `capacity` entries; `cache` lists most recently used first after each access. */
export function lru(capacity: number, sequence: string[]): LruResult {
  const m = new Map<string, true>();
  const steps: LruStep[] = [];
  let hits = 0;
  for (const key of sequence) {
    const hit = m.has(key);
    let evicted: string | null = null;
    if (hit) { hits++; m.delete(key); }
    else if (m.size >= capacity) { evicted = m.keys().next().value ?? null; if (evicted !== null) m.delete(evicted); }
    m.set(key, true);
    steps.push({ key, hit, evicted, cache: [...m.keys()].reverse() });
  }
  return { steps, hits, misses: sequence.length - hits };
}

/** "A B, c a" -> ["A", "B", "C", "A"]: split on spaces/commas, upper-cased, capped. */
export const parseSequence = (s: string, max = 30) => s.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean).slice(0, max);

export type SimId = "hashing" | "rate-limit" | "lru";
export const SIMS: { id: SimId; title: string; keywords: string[] }[] = [
  { id: "hashing", title: "Consistent hashing", keywords: ["consistent hash", "hash ring", "sharding", "shard", "distributed cache", "partition"] },
  { id: "rate-limit", title: "Token-bucket rate limiter", keywords: ["rate limit", "rate-limit", "ratelimit", "throttl", "token bucket", "leaky bucket"] },
  { id: "lru", title: "LRU cache", keywords: ["lru", "least recently used", "cache eviction", "eviction policy", "caching"] },
];

/** The first simulation whose keywords appear in any of the texts (topic, title, about). */
export function matchSim(...texts: (string | null | undefined)[]): SimId | null {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  if (!hay) return null;
  return SIMS.find((s) => s.keywords.some((k) => hay.includes(k)))?.id ?? null;
}
