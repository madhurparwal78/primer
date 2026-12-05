import pg from "pg";
import { config } from "./config";

export const LOCAL_USER = "local";

const g = globalThis as unknown as { __pgPool?: pg.Pool };
export const pool: pg.Pool = (g.__pgPool ??= new pg.Pool({ connectionString: config.DATABASE_URL }));

export async function q<T>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

export const toVec = (v: number[]) => `[${v.join(",")}]`;
