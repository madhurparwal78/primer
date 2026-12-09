import { execSync } from "node:child_process";
import pg from "pg";

// Tests get their own, freshly created database so a running app/worker (or real data) can never interfere with them.
export const TEST_DB_URL = (process.env.TEST_DATABASE_URL ?? "postgres://primer:primer@localhost:5433/primer_test");

export default async function setup() {
  const url = new URL(TEST_DB_URL);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString() });
  await admin.connect();
  const db = url.pathname.slice(1);
  if (!db.endsWith("_test")) throw new Error(`refusing to reset non-test database "${db}"`);
  // Fresh database every run: leftovers from earlier runs made counts in integration tests flaky.
  await admin.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${db}"`);
  await admin.end();
  // Migrate once for the whole run. Per-file migrations each spawned tsx and could exceed the 10 s hook timeout
  // on a busy machine, failing a whole file at random.
  execSync("npx tsx scripts/migrate.ts", { stdio: "ignore", env: { ...process.env, DATABASE_URL: TEST_DB_URL } });
}
