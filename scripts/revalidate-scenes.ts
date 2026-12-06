// One-off: re-run today's scene rules (parseScene) over stored animations and deep-dive scenes.
// Repaired scenes are saved; scenes that no longer pass are removed (animation row deleted / article scene → null).
// Usage: npx tsx scripts/revalidate-scenes.ts [--dry]
import { pool, q } from "../src/lib/db";
import { parseScene } from "../src/lib/scene";
import type { DeepDive, Scene } from "../src/lib/types";

const dry = process.argv.includes("--dry");
// jsonb reorders keys: compare canonically.
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canon(x)])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const tally = { animations: { checked: 0, ok: 0, repaired: 0, removed: 0 }, deepdives: { checked: 0, ok: 0, repaired: 0, removed: 0 } };

for (const a of await q<{ id: string; scene: Scene }>(`SELECT id, scene FROM animations`)) {
  tally.animations.checked++;
  const s = parseScene(a.scene);
  if (s && same(s, a.scene)) { tally.animations.ok++; continue; }
  if (s) {
    tally.animations.repaired++;
    if (!dry) await q(`UPDATE animations SET scene = $2 WHERE id = $1`, [a.id, JSON.stringify(s)]);
  } else {
    tally.animations.removed++;
    if (!dry) await q(`DELETE FROM animations WHERE id = $1`, [a.id]); // its MP4 goes with the next media GC
  }
}

for (const d of await q<{ item_id: string; article: DeepDive }>(
  `SELECT item_id, article FROM deepdives WHERE article IS NOT NULL AND jsonb_typeof(article->'scene') = 'object'`)) {
  tally.deepdives.checked++;
  const s = parseScene(d.article.scene);
  if (s && same(s, d.article.scene)) { tally.deepdives.ok++; continue; }
  tally.deepdives[s ? "repaired" : "removed"]++;
  // Slides pointing at the scene: clamp their step, or show no visual once the scene is gone.
  const slides = (d.article.slides ?? []).map((x) => x.visual !== "scene" ? x
    : s ? { ...x, focus: Math.min(x.focus ?? 0, s.steps.length - 1) } : { title: x.title, points: x.points, visual: "none" as const });
  if (!dry) await q(`UPDATE deepdives SET article = $2 WHERE item_id = $1`, [d.item_id, JSON.stringify({ ...d.article, scene: s, slides })]);
}

console.log(`${dry ? "[dry run] " : ""}scenes:`, JSON.stringify(tally));
await pool.end();
