import { q } from "./db";
import { queryHash } from "./url";
import type { RawItem } from "./types";

/** The cached results while fresh, without fetching (null on a miss). */
export async function peekCached<T = RawItem>(connector: string, query: string, ttlDays = 7): Promise<T[] | null> {
  const [hit] = await q<{ results: T[] }>(
    "SELECT results FROM query_cache WHERE query_hash = $1 AND connector = $2 AND fetched_at > now() - make_interval(secs => $3::float8 * 86400)",
    [queryHash(connector, query), connector, ttlDays],
  );
  return hit?.results ?? null;
}

export async function cached<T = RawItem>(connector: string, query: string, fn: () => Promise<T[]>, ttlDays = 7): Promise<T[]> {
  const hash = queryHash(connector, query);
  const hit = await peekCached<T>(connector, query, ttlDays);
  if (hit) return hit;
  const results = await fn();
  await q(
    `INSERT INTO query_cache (query_hash, connector, results) VALUES ($1, $2, $3)
     ON CONFLICT (query_hash, connector) DO UPDATE SET results = EXCLUDED.results, fetched_at = now()`,
    [hash, connector, JSON.stringify(results)],
  );
  return results;
}
