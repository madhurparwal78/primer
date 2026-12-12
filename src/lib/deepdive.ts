import { config } from "@/lib/config";
import { canUseAi, OWN_AI_REQUIRED } from "@/lib/ai-settings";
import { q, pool } from "@/lib/db";
import { ITEM_COLS, getFeed } from "@/lib/feed";
import { clip, jaccard, lexicalMatch, publisherLabel, terms } from "@/lib/rag";
import { getBoss } from "@/lib/research/enqueue";
import type { DeepDive, FeedCandidate, Slide, VideoStatus } from "@/lib/types";
import { sentences } from "@/lib/text";

// pg-boss fetches by priority DESC: a learner's click jumps ahead of pre-generation.
const ON_DEMAND = 10;
const PREGEN = 0;
const sendDeepDive = async (itemId: string, priority: number) =>
  (await getBoss()).send("deepdive", { itemId }, { retryLimit: 0, expireInSeconds: 1800, priority });

export const DEEPDIVE_FAILED = "Couldn't write this article right now. Try again in a few minutes.";

export type DeepDiveStatus = "none" | "queued" | "running" | "ready" | "failed";

/** POST: idempotent (queued/running/ready are returned as-is; failed may be retried), DEEPDIVE_DAILY_CAP new articles per user per 24h. */
export async function requestDeepDive(itemId: string, userId: string): Promise<{ status: DeepDiveStatus } | { error: string; code: string; status: 403 | 404 | 429 }> {
  const client = await pool.connect();
  let enqueue = false;
  let status: DeepDiveStatus;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('deepdive:' || $1))", [userId]); // serializes this user's cap check
    if (!(await client.query(`SELECT 1 FROM content_items WHERE id = $1`, [itemId])).rowCount) {
      await client.query("ROLLBACK");
      return { error: "We couldn't find that card. It may have been removed.", code: "not_found", status: 404 };
    }
    const [row] = (await client.query<{ status: DeepDiveStatus; pregen: boolean }>(`SELECT status, pregen FROM deepdives WHERE item_id = $1`, [itemId])).rows;
    if (row && row.status !== "failed") {
      status = row.status;
      // Pre-generation queued it at low priority: re-send at on-demand priority (the job claim makes the duplicate a no-op).
      enqueue = row.status === "queued" && row.pregen;
    } else {
      if (!(await canUseAi(userId))) { // a new article runs on the requester's engine (deepdives.ai_user)
        await client.query("ROLLBACK");
        return { error: OWN_AI_REQUIRED, code: "own_ai_required", status: 403 };
      }
      const { n } = (await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM deepdive_requests WHERE user_id = $1 AND created_at > now() - interval '24 hours'`, [userId],
      )).rows[0];
      if (n >= config.DEEPDIVE_DAILY_CAP) {
        await client.query("ROLLBACK");
        return { error: "You've opened today's limit of new articles. Try again tomorrow.", code: "daily_limit", status: 429 };
      }
      await client.query(
        `INSERT INTO deepdives (item_id, status, ai_user) VALUES ($1, 'queued', $2)
         ON CONFLICT (item_id) DO UPDATE SET status = 'queued', pregen = false, ai_user = $2, error = NULL, article = NULL, created_at = now(), updated_at = now()`,
        [itemId, userId],
      );
      await client.query(`INSERT INTO deepdive_requests (user_id, item_id) VALUES ($1, $2)`, [userId, itemId]);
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
      await sendDeepDive(itemId, ON_DEMAND);
    } catch (e) {
      await q(`UPDATE deepdives SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE item_id = $1`,
        [itemId, DEEPDIVE_FAILED, `enqueue failed: ${String(e)}`]);
      throw e;
    }
  }
  return { status };
}

/** GET: status + article (when ready) + the item card itself; null when the item doesn't exist. */
export async function getDeepDive(itemId: string): Promise<{ status: DeepDiveStatus; error?: string; article?: DeepDive; video?: VideoStatus | null; item: FeedCandidate } | null> {
  // One round trip: item card + deep-dive row + its rendered video (the Manim video renders after the text).
  const [found] = await q<FeedCandidate & { dd_status: DeepDiveStatus | null; dd_article: DeepDive | null; dd_error: string | null; anim_id: string | null }>(
    `SELECT ${ITEM_COLS}, ci.topic, 0::real AS relevance, d.status AS dd_status, d.article AS dd_article, d.error AS dd_error,
            (SELECT a.id FROM animations a WHERE a.item_id = ci.id AND a.render_status = 'ready' ORDER BY a.created_at DESC LIMIT 1) AS anim_id
       FROM content_items ci LEFT JOIN deepdives d ON d.item_id = ci.id WHERE ci.id = $1`,
    [itemId],
  );
  if (!found) return null;
  const { dd_status, dd_article, dd_error, anim_id, ...item } = found;
  if (!dd_status) return { status: "none", item };
  const row = { status: dd_status, article: dd_article, error: dd_error };
  let article: DeepDive | undefined;
  if (row.status === "ready" && row.article) {
    article = {
      ...row.article, slides: uniqueFlowSlides(row.article.slides ?? []), flow: row.article.flow ?? null,
      // older articles: subtitle could repeat the title
      subtitle: distinctSubtitle(row.article.subtitle ?? "", row.article.title, row.article.markdown), videoUrl: anim_id ? `/api/animations/${anim_id}/video` : null,
      // older articles stored connector names ("searxng"): always show the publisher
      sources: row.article.sources.map((x) => ({ ...x, source: publisherLabel(x.url, x.source) })),
    };
  }
  return { status: row.status, ...(row.error ? { error: row.error } : {}), ...(article ? { article, video: await videoStatus(itemId) } : { video: null }), item };
}

const VIDEO_MESSAGES: Record<VideoStatus["status"], string> = {
  none: "No video for this article. The slideshow walks through it.",
  queued: "Video is waiting its turn.",
  writing: "Writing the animation.",
  rendering: "Rendering the video.",
  ready: "Video ready.",
  failed: "Couldn't make a video for this article. The slideshow covers the same steps.",
};

/** The article's latest video row + an ETA from the median of the last 20 successful write+render durations. */
export async function videoStatus(itemId: string): Promise<VideoStatus> {
  const [a] = await q<{ render_status: VideoStatus["status"]; queued_at: Date | null; started_at: Date | null; attempt: number; median: number | null }>(
    `SELECT a.render_status, a.queued_at, a.started_at, a.attempt,
            (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM x.finished_at - x.started_at))::float8
               FROM (SELECT finished_at, started_at FROM animations WHERE render_status = 'ready' AND started_at IS NOT NULL AND finished_at IS NOT NULL
                      ORDER BY finished_at DESC LIMIT 20) x) AS median
       FROM animations a WHERE a.item_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
    [itemId],
  );
  const status = a?.render_status ?? "none";
  const active = status === "queued" || status === "writing" || status === "rendering";
  const elapsed = a?.started_at ? (Date.now() - a.started_at.getTime()) / 1000 : 0;
  const message = status === "writing" && a!.attempt > 0 ? `Fixing the animation (attempt ${a!.attempt + 1} of 3).` : VIDEO_MESSAGES[status];
  return {
    status, message, attempt: a?.attempt ?? 0,
    queuedAt: a?.queued_at?.toISOString() ?? null, startedAt: a?.started_at?.toISOString() ?? null,
    etaSeconds: active && a!.median != null ? Math.max(10, Math.round(a!.median - elapsed)) : null,
  };
}

/**
 * Pre-write articles for the items a learner reaches first: a fresh session's feed order, skipping items whose deep dive
 * is already queued/running/ready, at most `max`. Low pg-boss priority; not counted against DEEPDIVE_DAILY_CAP.
 */
export async function pregenDeepDives(goalId: string, max: number): Promise<number> {
  if (max <= 0) return 0;
  const ids = (await getFeed(goalId, () => 0.5)).flatMap((c) => (c.kind === "item" ? [c.item.id] : []));
  if (!ids.length) return 0;
  const busy = new Set((await q<{ item_id: string }>(
    `SELECT item_id FROM deepdives WHERE item_id = ANY($1::uuid[]) AND status IN ('queued', 'running', 'ready')`, [ids],
  )).map((r) => r.item_id));
  const todo = ids.filter((id) => !busy.has(id)).slice(0, max);
  if (!todo.length) return 0;
  const queued = new Set((await q<{ item_id: string }>(
    `INSERT INTO deepdives (item_id, status, pregen, ai_user) SELECT unnest($1::uuid[]), 'queued', true, (SELECT user_id FROM goals WHERE id = $2)
     ON CONFLICT (item_id) DO UPDATE SET status = 'queued', pregen = true, ai_user = EXCLUDED.ai_user, error = NULL, article = NULL, created_at = now(), updated_at = now()
       WHERE deepdives.status = 'failed'
     RETURNING item_id`, [todo, goalId],
  )).map((r) => r.item_id));
  const toSend = todo.filter((x) => queued.has(x)); // feed order: equal priority runs FIFO
  if (toSend.length) {
    await (await getBoss()).insert("deepdive", toSend.map((itemId) => ({ data: { itemId }, retryLimit: 0, expireInSeconds: 1800, priority: PREGEN })));
  }
  return toSend.length;
}

/** Deep-dive counts for a goal's items (GET /api/goals/[id]). */
export async function goalDeepDives(goalId: string): Promise<{ ready: number; pending: number }> {
  const [r] = await q<{ ready: number; pending: number }>(
    `SELECT count(*) FILTER (WHERE d.status = 'ready')::int AS ready, count(*) FILTER (WHERE d.status IN ('queued', 'running'))::int AS pending
       FROM goal_items gi JOIN deepdives d ON d.item_id = gi.item_id WHERE gi.goal_id = $1`,
    [goalId],
  );
  return r;
}

const noCites = (s: string) => s.replace(/\s*\[\d+\]/g, "").trim();

/** Subtitle must add something: if it repeats the title, use the article's first sentence instead. */
export function distinctSubtitle(subtitle: string, title: string, markdown: string): string {
  const s = clip(subtitle.trim(), 200);
  if (s && s.toLowerCase() !== title.trim().toLowerCase() && jaccard(s, title) <= 0.85) return s;
  const first = sentences(markdown.replace(/^#.*$/gm, "").replace(/\s*\[\d+\]/g, "")).map((x) => x.trim()).find((x) => x.split(" ").length >= 5);
  return first ? clip(first, 140) : "";
}

/** Older articles walked the same flow step on several slides: keep the first slide per step. */
export const uniqueFlowSlides = (slides: Slide[]) =>
  slides.filter((s, i) => s.visual !== "flow" || slides.findIndex((o) => o.visual === "flow" && o.focus === s.focus) === i);

/**
 * Small models often cite nothing (or only [1]). Every uncited paragraph gets [n] for the source text (texts[n-1]) it
 * shares the most terms with (>= 3), so an article credits each source it actually draws on. Headings are left alone.
 */
export function citeParagraphs(md: string, texts: string[]): string {
  const srcTerms = texts.map(terms);
  return md.split(/\n{2,}/).map((b) => {
    if (/^#{1,6}\s/.test(b.trim()) || /\[\d+\]/.test(b)) return b;
    const t = terms(b);
    let best = -1;
    let most = 2;
    srcTerms.forEach((src, i) => {
      let n = 0;
      for (const w of t) if (src.has(w)) n++;
      if (n > most) [best, most] = [i, n];
    });
    return best < 0 ? b : b.replace(/(\s*)$/, ` [${best + 1}]$1`);
  }).join("\n\n");
}

/**
 * LLM slides → contract: title <= 60, 1-3 points <= 110 that share a term with the sources, visual only when it has
 * something to show (flow step / scene), at most 8. Null when fewer than 4 slides survive.
 */
export function gradeSlides(
  raw: { title: string; points: string[]; visual?: string | null; focus?: number | null }[] | null | undefined,
  flow: string[] | null, hasScene: boolean, context: string,
): Slide[] | null {
  const src = terms(context);
  const flowFoci = new Set<number>(); // one slide per flow step: the same flow is never walked again
  const slides = (raw ?? []).flatMap((r): Slide[] => {
    const points = r.points.map((p) => clip(noCites(p), 110)).filter((p) => p && lexicalMatch(src, p)).slice(0, 3);
    if (!points.length || !r.title?.trim()) return [];
    const focus = Math.round(r.focus ?? 0);
    const f = flow ? Math.min(Math.max(focus, 0), flow.length - 1) : 0;
    if (r.visual === "flow" && flow && !flowFoci.has(f)) {
      flowFoci.add(f);
      return [{ title: clip(r.title, 60), points, visual: "flow", focus: f }];
    }
    if (r.visual === "scene" && hasScene) return [{ title: clip(r.title, 60), points, visual: "scene", focus: Math.max(focus, 0) }];
    return [{ title: clip(r.title, 60), points, visual: "none" }];
  }).slice(0, 8);
  return slides.length >= 4 ? slides : null;
}

/** Deterministic slides: one per article section (first 1-2 sentences), flow steps after "How it works", max 8, never empty. */
export function slidesFromArticle(markdown: string, flow: string[] | null, title: string): Slide[] {
  const sections = markdown.split(/^##\s+/m).slice(1).map((sec) => {
    const [head, ...body] = sec.split("\n");
    const prose = body.join(" ").replace(/^[-*>]\s+/gm, "").replace(/[*_`#]/g, "");
    const lead = sentences(noCites(prose)).filter((x) => x.split(" ").length >= 4).slice(0, 2);
    return { title: clip(head, 60), points: lead.map((x) => clip(x, 110)) };
  }).filter((x) => x.title && x.points.length);
  const flowSlides: Slide[] = (flow ?? []).map((step, i) => ({ title: clip(`Step ${i + 1}`, 60), points: [clip(step, 110)], visual: "flow", focus: i }));
  const slides: Slide[] = [];
  let placed = false;
  for (const s of sections) {
    slides.push({ title: s.title, points: s.points, visual: "none" });
    if (!placed && /how it works/i.test(s.title)) { slides.push(...flowSlides); placed = true; }
  }
  if (!placed) slides.push(...flowSlides);
  const firstSentence = sentences(noCites(markdown.replace(/^#.*$/gm, ""))).find((x) => x.trim());
  return slides.length ? slides.slice(0, 8) : [{ title: clip(title, 60), points: [clip(firstSentence ?? title, 110)], visual: "none" }];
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
