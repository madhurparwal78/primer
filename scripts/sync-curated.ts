import { syncCurated } from "../src/lib/research/curated-sync";
import { pool } from "../src/lib/db";

// Usage: npm run sync-curated [-- owner/repo | freecodecamp ...]  (no args = every list + freeCodeCamp + 3Blue1Brown; the worker also runs this weekly)
const only = process.argv.slice(2);
console.log(`[sync-curated] ${only.length ? only.join(", ") : "all lists"}`);
console.log(`[sync-curated] added ${await syncCurated(only.length ? only : undefined)} items`);
await pool.end();
