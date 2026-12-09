import pg from "pg";
import { config } from "./config";

export const LOCAL_USER = "local";

const g = globalThis as unknown as { __pgPool?: pg.Pool };
export const pool: pg.Pool = (g.__pgPool ??= new pg.Pool({ connectionString: config.DATABASE_URL }));

export async function q<T>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

export const toVec = (v: number[]) => `[${v.join(",")}]`;

/**
 * Run fn in a transaction on one pooled client: COMMIT on success; on error ROLLBACK (its own failure is swallowed so the
 * original error surfaces) and the client is discarded rather than returned to the pool in an unknown state.
 */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let failed: Error | undefined;
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    failed = e instanceof Error ? e : new Error(String(e));
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release(failed);
  }
}
