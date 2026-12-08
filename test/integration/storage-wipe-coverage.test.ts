import { afterAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { pool, q } from "@/lib/db";
import { USER_DATA_TABLES } from "@/lib/storage";

// Tables that belong to the account, not to the user's data, and are kept by "Delete all my data".
const ACCOUNT_TABLES = new Set(["users"]);

describe("Delete all my data covers every table with user data", () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "ignore" });
  afterAll(() => pool.end());
  it("every public table with a user_id column is wiped or explicitly kept", async () => {
    const rows = await q<{ table_name: string }>(
      `SELECT DISTINCT table_name FROM information_schema.columns WHERE column_name = 'user_id' AND table_schema = 'public'`);
    const covered = new Set<string>([...USER_DATA_TABLES, ...ACCOUNT_TABLES]);
    expect(rows.map((r) => r.table_name).filter((t) => !covered.has(t))).toEqual([]);
  });
});
