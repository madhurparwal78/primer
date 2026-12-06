// API latency: p50/p95 over N sequential calls (after 2 warm-ups) against a running app. Read-only GETs.
// usage: BASE=http://localhost:3000 N=20 npx tsx scripts/bench.ts
import { pool, q } from "../src/lib/db";

const BASE = process.env.BASE ?? "http://localhost:3000";
const N = Number(process.env.N ?? 20);
const [goal] = await q<{ id: string }>(
  `SELECT g.id FROM goals g ORDER BY (SELECT count(*) FROM goal_items gi WHERE gi.goal_id = g.id) DESC LIMIT 1`);
const [item] = await q<{ item_id: string }>(`SELECT item_id FROM deepdives WHERE status = 'ready' ORDER BY updated_at DESC LIMIT 1`);
await pool.end();
if (!goal) throw new Error("no goals in this database");

const paths = [
  "/api/goals", `/api/goals/${goal.id}`, `/api/goals/${goal.id}/feed`,
  ...(item ? [`/api/items/${item.item_id}/deepdive`] : []), `/api/search?q=neural+network&goalId=${goal.id}`, "/api/storage",
];
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
console.log(`| endpoint | p50 ms | p95 ms |\n|---|---|---|`);
for (const p of paths) {
  const times: number[] = [];
  for (let i = 0; i < N + 2; i++) {
    const t = performance.now();
    const r = await fetch(BASE + p);
    await r.arrayBuffer();
    if (r.status === 404 && p === "/api/storage") break; // not deployed yet
    if (i >= 2) times.push(performance.now() - t);
  }
  if (times.length) console.log(`| ${p.replace(goal.id, ":goal").replace(item?.item_id ?? "-", ":item")} | ${pct(times, 0.5).toFixed(1)} | ${pct(times, 0.95).toFixed(1)} |`);
}
