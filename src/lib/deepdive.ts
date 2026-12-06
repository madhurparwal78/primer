import { config } from "@/lib/config";
import { q, pool } from "@/lib/db";
import { ITEM_COLS } from "@/lib/feed";
import { terms } from "@/lib/rag";
import { getBoss } from "@/lib/research/enqueue";
import type { DeepDive, FeedCandidate } from "@/lib/types";

export type DeepDiveStatus = "none" | "queued" | "running" | "ready" | "failed";

/** POST: idempotent (queued/running/ready are returned as-is; failed may be retried), DEEPDIVE_DAILY_CAP per 24h. */
export async function requestDeepDive(itemId: string): Promise<{ status: DeepDiveStatus } | { error: string; status: 404 | 429 }> {
  const client = await pool.connect();
  let enqueue = false;
  let status: DeepDiveStatus;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('deepdive'))"); // serializes the cap check
    if (!(await client.query(`SELECT 1 FROM content_items WHERE id = $1`, [itemId])).rowCount) {
      await client.query("ROLLBACK");
      return { error: "item not found", status: 404 };
    }
    const [row] = (await client.query<{ status: DeepDiveStatus }>(`SELECT status FROM deepdives WHERE item_id = $1`, [itemId])).rows;
    if (row && row.status !== "failed") {
      status = row.status;
    } else {
      const { n } = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM deepdives WHERE created_at > now() - interval '24 hours'`)).rows[0];
      if (n >= config.DEEPDIVE_DAILY_CAP) {
        await client.query("ROLLBACK");
        return { error: "Daily deep-dive limit reached.", status: 429 };
      }
      await client.query(
        `INSERT INTO deepdives (item_id, status) VALUES ($1, 'queued')
         ON CONFLICT (item_id) DO UPDATE SET status = 'queued', error = NULL, article = NULL, created_at = now(), updated_at = now()`,
        [itemId],
      );
      status = "queued";
      enqueue = true;
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  if (enqueue) {
    try {
      await (await getBoss()).send("deepdive", { itemId }, { retryLimit: 0, expireInSeconds: 1800 });
    } catch (e) {
      await q(`UPDATE deepdives SET status = 'failed', error = $2, updated_at = now() WHERE item_id = $1`, [itemId, `enqueue failed: ${String(e)}`]);
      throw e;
    }
  }
  return { status };
}

/** GET: status + article (when ready) + the item card itself; null when the item doesn't exist. */
export async function getDeepDive(itemId: string): Promise<{ status: DeepDiveStatus; error?: string; article?: DeepDive; item: FeedCandidate } | null> {
  const [item] = await q<FeedCandidate>(`SELECT ${ITEM_COLS}, ci.topic, 0::real AS relevance FROM content_items ci WHERE ci.id = $1`, [itemId]);
  if (!item) return null;
  const [row] = await q<{ status: DeepDiveStatus; article: DeepDive | null; error: string | null }>(
    `SELECT status, article, error FROM deepdives WHERE item_id = $1`,
    [itemId],
  );
  if (!row) return { status: "none", item };
  return { status: row.status, ...(row.error ? { error: row.error } : {}), ...(row.status === "ready" && row.article ? { article: row.article } : {}), item };
}

/** Links → their text; bare/angle URLs removed (the sources list carries URLs). */
export const stripUrls = (md: string) =>
  md.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\((?:https?:|www\.)[^)]*\)/g, "$1").replace(/<?(?:https?:\/\/|www\.)[^\s)>\]]+>?/g, "").replace(/[ \t]+$/gm, "");

/** Small models double-escape JSON strings: literal "\\n" / "\\t" arrive as text. */
export const unescapeMarkdown = (md: string) => md.replace(/(\\r)?\\n/g, "\n").replace(/\\t/g, " ").replace(/\\"/g, '"');

/**
 * Citations: keep [k] only for real sources 1..n; "[1, 2]" / "[1][2]" become [1][2]; placeholders like [n], [x], [?],
 * [source], [citation needed] and out-of-range numbers are removed. Markdown links "[text](…)" are left alone.
 */
export function fixCitations(md: string, n: number): string {
  return md
    .replace(/\[([^\]\n]{1,30})\](?!\()/g, (m, inner: string) => {
      const t = inner.trim();
      if (/^\d+(\s*[,;–-]\s*\d+)*$/.test(t)) {
        return t.split(/\s*[,;–-]\s*/).map(Number).filter((k) => k >= 1 && k <= n).map((k) => `[${k}]`).join("");
      }
      return /^(n|x|k|\?|\.\.\.|…|source s?\d*|sources?|ref|refs?|cite|citation( needed)?|\d+\s*\+)$/i.test(t) ? "" : m;
    })
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");
}

/**
 * Keep headings; drop paragraphs sharing < 2 non-stopword terms with the context (ungrounded); drop citations to
 * sources that don't exist.
 */
export function groundMarkdown(md: string, context: string, nSources: number): string {
  const ctx = terms(context);
  return stripUrls(fixCitations(unescapeMarkdown(md), nSources))
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => {
      if (!b) return false;
      if (/^#{1,6}\s/.test(b)) return true;
      let shared = 0;
      for (const w of terms(b)) if (ctx.has(w) && ++shared >= 2) return true;
      return false;
    })
    .filter((b, i, all) => !/^#{1,6}\s/.test(b) || (all[i + 1] !== undefined && !/^#{1,6}\s/.test(all[i + 1]))) // no empty sections
    .join("\n\n");
}
