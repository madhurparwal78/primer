// One-off (re-runnable) cleanup of stored content:
// 1. card gate on non-curated items: clears site-chrome sentences from summary/about/learn/key points/flow and deletes
//    items left with no learning content (goal links, quizzes, interactions and deep dives cascade);
// 2. emoji: stripped from every stored text field (items, quizzes, topic names everywhere, animations, deep dives);
// 3. titles: site suffixes / trailing "..." removed (all items); fragment titles ("· 2.") and blocked low-quality domains
//    (Q&A farms, app stores, social networks) are deleted. Key points: >= 30 chars, not cut off, no near-duplicates.
// Usage: npx tsx scripts/clean-cards.ts [--dry-run]
import { pool, q } from "../src/lib/db";
import { cleanTitle, gateCard, isBlockedUrl, stripEmoji } from "../src/lib/rag";

const dry = process.argv.includes("--dry-run");
type Row = { id: string; title: string; url: string; curated: boolean; summary: string; about: string | null; learn: string | null; key_points: string[]; flow: string[] | null };
const all = await q<Row>(`SELECT id, title, canonical_url AS url, curated, summary, about, learn, key_points, flow FROM content_items`);
const remove: string[] = [];
let retitled = 0;
for (const r of all) {
  const title = cleanTitle(r.title);
  if (!title || isBlockedUrl(r.url)) {
    remove.push(r.id);
    console.log(`delete: ${JSON.stringify(r.title)} (${!title ? "fragment title" : "blocked domain"}) ${r.url}`);
  } else if (title !== r.title) {
    retitled++;
    if (!dry) await q(`UPDATE content_items SET title = $2 WHERE id = $1`, [r.id, title]);
    r.title = title;
  }
}
console.log(`${dry ? "[dry run] " : ""}titles: cleaned ${retitled}`);
const rows = all.filter((r) => !r.curated && !remove.includes(r.id));
let updated = 0;
for (const r of rows) {
  const g = gateCard({ summary: r.summary, about: r.about, learn: r.learn, keyPoints: r.key_points, flow: r.flow }, r.title);
  if (!g) {
    remove.push(r.id);
    console.log(`delete: ${r.title} (no learning content left)`);
    continue;
  }
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y); // arrays compare by value
  const changed = g.summary !== r.summary || g.about !== r.about || g.learn !== r.learn || !same(g.keyPoints, r.key_points) || !same(g.flow, r.flow);
  if (!changed) continue;
  updated++;
  console.log(`clean:  ${r.title}`);
  if (!dry) {
    await q(`UPDATE content_items SET summary = $2, about = $3, learn = $4, key_points = $5, flow = $6 WHERE id = $1`,
      [r.id, g.summary, g.about, g.learn, g.keyPoints, g.flow]);
  }
}
if (!dry && remove.length) await q(`DELETE FROM content_items WHERE id = ANY($1::uuid[])`, [remove]);
console.log(`${dry ? "[dry run] " : ""}card gate: checked ${rows.length}, cleaned ${updated}; deleted in total ${remove.length}`);

// Emoji pass. Topic names are stripped identically wherever they appear, so feed topic filters keep matching.
const deep = (v: unknown): unknown =>
  typeof v === "string" ? stripEmoji(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
const changedRows = async (table: string, key: string, cols: string[], where = "true") => {
  const all = await q<Record<string, unknown>>(`SELECT ${key} AS row_key, ${cols.join(", ")} FROM ${table} WHERE ${where}`);
  let n = 0;
  for (const r of all) {
    const next = Object.fromEntries(cols.map((c) => [c, deep(r[c])]));
    if (cols.every((c) => JSON.stringify(next[c]) === JSON.stringify(r[c]))) continue;
    n++;
    if (dry) continue;
    const jsonCols = new Set(["scene", "article", "topics"]);
    await q(
      `UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 2}${jsonCols.has(c) ? "::jsonb" : ""}`).join(", ")} WHERE ${key} = $1`,
      [r.row_key, ...cols.map((c) => (jsonCols.has(c) ? JSON.stringify(next[c]) : next[c]))],
    );
  }
  return n;
};
const counts = {
  content_items: await changedRows("content_items", "id", ["title", "summary", "topic", "about", "learn", "key_points", "flow"]),
  quiz_questions: await changedRows("quiz_questions", "id", ["question", "choices", "explanation"]),
  goals_topics: await changedRows("goals", "id", ["topics"]),
  goal_items: await changedRows("goal_items", "(goal_id::text || '/' || item_id::text)", ["topic"]),
  animations: await changedRows("animations", "id", ["topic", "title", "scene"]),
  deepdives: await changedRows("deepdives", "item_id", ["article"], "article IS NOT NULL"),
};
console.log(`${dry ? "[dry run] " : ""}emoji: rows changed per table`, counts);
await pool.end();
