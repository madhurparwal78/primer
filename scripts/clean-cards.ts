// One-off (re-runnable): apply the card gate to already stored non-curated items. Clears site-chrome sentences from
// summary/about/learn/key points/flow and deletes items left with no learning content (goal links, quizzes,
// interactions and deep dives cascade). Usage: npx tsx scripts/clean-cards.ts [--dry-run]
import { pool, q } from "../src/lib/db";
import { gateCard } from "../src/lib/rag";

const dry = process.argv.includes("--dry-run");
type Row = { id: string; title: string; summary: string; about: string | null; learn: string | null; key_points: string[]; flow: string[] | null };
const rows = await q<Row>(`SELECT id, title, summary, about, learn, key_points, flow FROM content_items WHERE NOT curated`);
let updated = 0;
const remove: string[] = [];
for (const r of rows) {
  const g = gateCard({ summary: r.summary, about: r.about, learn: r.learn, keyPoints: r.key_points, flow: r.flow });
  if (!g) {
    remove.push(r.id);
    console.log(`delete: ${r.title}`);
    continue;
  }
  const changed = g.summary !== r.summary || g.about !== r.about || g.learn !== r.learn || g.keyPoints.length !== r.key_points.length || g.flow !== r.flow;
  if (!changed) continue;
  updated++;
  console.log(`clean:  ${r.title}`);
  if (!dry) {
    await q(`UPDATE content_items SET summary = $2, about = $3, learn = $4, key_points = $5, flow = $6 WHERE id = $1`,
      [r.id, g.summary, g.about, g.learn, g.keyPoints, g.flow]);
  }
}
if (!dry && remove.length) await q(`DELETE FROM content_items WHERE id = ANY($1::uuid[])`, [remove]);
console.log(`${dry ? "[dry run] " : ""}checked ${rows.length}, cleaned ${updated}, deleted ${remove.length}`);
await pool.end();
