import { q, LOCAL_USER } from "@/lib/db";
import { REL, mmr } from "@/lib/rag";
import type { FeedCandidate, FeedCard, StoredTopic } from "@/lib/types";

type ItemCard = Extract<FeedCard, { kind: "item" }>;
type QuizCard = Extract<FeedCard, { kind: "quiz" }>;

const DAY_MS = 86_400_000;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function score(c: FeedCandidate, affinity: Record<string, number>, now = Date.now(), mastery?: Record<string, number>): number {
  const fresh =
    c.type !== "paper" && c.type !== "news" ? 0.5
    : c.publishedAt ? Math.exp(-Math.max(0, now - Date.parse(c.publishedAt)) / DAY_MS / 30)
    : 0.3;
  const weakTopic = mastery && c.topic ? 1 - clamp01(mastery[c.topic] ?? 0) : 0;
  return 0.45 * c.relevance + 0.15 * fresh + 0.15 * c.quality + 0.15 * clamp01(affinity[c.type] ?? 0.5) + 0.1 * (c.curated ? 1 : 0) +
    0.1 * weakTopic + (c.keyPoints?.length ? 0.05 : 0) + (c.source === "youtube:explainer" || c.source === "youtube:3b1b" ? 0.05 : 0);
}

/** Exposure × Laplace-smoothed recall accuracy, 0..1. Unseen topic = 0. Reveal-card got_it/not_yet weigh like quiz right/wrong. */
export const masteryOf = (s: { views: number; correct: number; wrong: number; gotIt?: number; notYet?: number }) => {
  const right = s.correct + (s.gotIt ?? 0);
  const wrong = s.wrong + (s.notYet ?? 0);
  return Math.min(1, s.views / 10) * ((right + 1) / (right + wrong + 2));
};

/** At most 1 curated card in every 4 (prefix-wise): adding one more curated to `sel` must keep the ratio. */
const curatedRoom = (sel: FeedCandidate[]) => sel.filter((c) => c.curated).length < Math.ceil((sel.length + 1) / 4);

/**
 * Pure session builder: score → MMR pick (topic quota keeps topics balanced, curated ≤ 1 in 4) → ~exploreRate random
 * picks from the rest → round-robin topics in curriculum order → no 3 consecutive cards of one type and no two curated
 * cards within 4 positions, when avoidable.
 */
export function rankAndArrange(
  cands: FeedCandidate[],
  affinity: Record<string, number>,
  opts: {
    rng: () => number;
    size: number;
    exploreRate?: number;
    mastery?: Record<string, number>;
    embeddings?: Map<string, number[]>;
    topicOrder?: string[];
  },
): FeedCandidate[] {
  const now = Date.now();
  const scored = cands
    .map((c) => ({ c, s: score(c, affinity, now, opts.mastery) }))
    .sort((a, b) => b.s - a.s);
  const k = scored.length > opts.size ? Math.round(opts.size * (opts.exploreRate ?? 0.2)) : 0;
  const quota = Math.ceil(opts.size / Math.max(1, new Set(scored.map((x) => x.c.topic)).size));
  const picked = mmr(scored, Math.min(opts.size, scored.length) - k, {
    score: (x) => x.s,
    vec: (x) => opts.embeddings?.get(x.c.id),
    lambda: REL.MMR_FEED,
    allow: (x, sel) =>
      sel.filter((p) => p.c.topic === x.c.topic).length < quota && (!x.c.curated || curatedRoom(sel.map((p) => p.c))),
  }).map((x) => x.c);
  const rest = scored.filter((x) => !picked.includes(x.c)).map((x) => x.c);
  for (let i = 0; i < k; i++) {
    const ok = rest.filter((c) => !c.curated || curatedRoom(picked));
    const from = ok.length ? ok : rest;
    const pick = from[Math.floor(opts.rng() * from.length)];
    picked.push(rest.splice(rest.indexOf(pick), 1)[0]);
  }

  const rank = (t: string | null) => {
    const i = t === null ? -1 : (opts.topicOrder ?? []).indexOf(t);
    return i === -1 ? Infinity : i;
  };
  const groups = new Map<string | null, FeedCandidate[]>();
  for (const c of picked) groups.set(c.topic, [...(groups.get(c.topic) ?? []), c]);
  const keys = [...groups.keys()].sort((a, b) => rank(a) - rank(b));
  const balanced: FeedCandidate[] = [];
  while (balanced.length < picked.length) {
    for (const key of keys) {
      const g = groups.get(key)!;
      if (g.length) balanced.push(g.shift()!);
    }
  }

  const out: FeedCandidate[] = [];
  while (balanced.length) {
    const n = out.length;
    const blocked = n >= 2 && out[n - 1].type === out[n - 2].type ? out[n - 1].type : null;
    const spaced = (c: FeedCandidate) => !c.curated || !out.slice(-3).some((o) => o.curated);
    const prefs = [(c: FeedCandidate) => c.type !== blocked && spaced(c), spaced, (c: FeedCandidate) => c.type !== blocked];
    const i = prefs.map((f) => balanced.findIndex(f)).find((x) => x >= 0) ?? 0;
    out.push(balanced.splice(i, 1)[0]);
  }
  return out;
}

export function interleave(items: ItemCard[], quizzes: QuizCard[], every = 5, sessionSize = 20): FeedCard[] {
  const out: FeedCard[] = [];
  const shown = items.slice(0, sessionSize);
  const upcoming = new Set(shown.map((c) => c.item.id));
  const pool = [...quizzes];
  let viewed = 0;
  let quizzed = 0;
  for (const it of shown) {
    out.push(it);
    viewed++;
    upcoming.delete(it.item.id);
    if (viewed % every !== 0) continue;
    // 1) due review from an earlier session (spaced repetition), 2) recall of what was just seen (so a first
    // session still quizzes), 3) anything already passed. Never quiz an item the user hasn't reached yet.
    const inSession = (id: string) => shown.some((c) => c.item.id === id);
    const recent = new Set(shown.slice(viewed - every, viewed).map((c) => c.item.id));
    const picks = [(q: QuizCard) => !inSession(q.itemId), (q: QuizCard) => recent.has(q.itemId), (q: QuizCard) => !upcoming.has(q.itemId)];
    const j = picks.map((f) => pool.findIndex(f)).find((x) => x >= 0) ?? -1;
    if (j < 0) continue;
    out.push(pool.splice(j, 1)[0]);
    quizzed++;
  }
  out.push({ kind: "session_end", viewed, quizzed });
  return out;
}

/** FeedCandidate columns except `topic` and `relevance` (callers choose those). */
export const ITEM_COLS = `ci.id, ci.type, ci.title, ci.summary, ci.canonical_url AS url, ci.external_id AS "externalId",
  ci.source, ci.difficulty, ci.quality, ci.curated, ci.license, ci.about, ci.learn, ci.key_points AS "keyPoints", ci.flow,
  to_char(ci.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "publishedAt"`;

/** Per goal topic: interaction counts behind masteryOf (+ distinct items viewed). */
async function topicActivity(goalId: string) {
  return q<{ topic: string; views: number; viewed: number; correct: number; wrong: number; gotIt: number; notYet: number }>(
    `SELECT gi.topic,
            count(*) FILTER (WHERE i.kind = 'view')::int AS views,
            count(DISTINCT gi.item_id) FILTER (WHERE i.kind = 'view')::int AS viewed,
            count(*) FILTER (WHERE i.kind = 'quiz_correct')::int AS correct,
            count(*) FILTER (WHERE i.kind = 'quiz_wrong')::int AS wrong,
            count(*) FILTER (WHERE i.kind = 'got_it')::int AS "gotIt",
            count(*) FILTER (WHERE i.kind = 'not_yet')::int AS "notYet"
       FROM interactions i
       LEFT JOIN quiz_questions qq ON qq.id = i.quiz_id
       JOIN goal_items gi ON gi.goal_id = i.goal_id AND gi.item_id = coalesce(i.item_id, qq.item_id)
      WHERE i.user_id = $1 AND i.goal_id = $2 AND gi.topic IS NOT NULL
      GROUP BY gi.topic`,
    [LOCAL_USER, goalId],
  );
}

/** GET /api/goals/[id] topicStats, in curriculum order (no embeddings). */
export async function topicStats(goalId: string, topics: Pick<StoredTopic, "name" | "order">[]) {
  const activity = await topicActivity(goalId);
  const counts = await q<{ topic: string; n: number }>(
    `SELECT topic, count(*)::int AS n FROM goal_items WHERE goal_id = $1 AND topic IS NOT NULL GROUP BY topic`,
    [goalId],
  );
  return [...topics].sort((a, b) => a.order - b.order).map((t) => {
    const a = activity.find((x) => x.topic === t.name);
    return {
      name: t.name, order: t.order, items: counts.find((x) => x.topic === t.name)?.n ?? 0, viewed: a?.viewed ?? 0,
      mastery: a ? masteryOf(a) : 0,
    };
  });
}

export async function getFeed(goalId: string, rng = Math.random, filter: { topic?: string; fresh?: boolean } = {}): Promise<FeedCard[]> {
  const rows = await q<FeedCandidate & { emb: string | null }>(
    `SELECT ${ITEM_COLS}, coalesce(gi.topic, ci.topic) AS topic, gi.relevance, ci.embedding::text AS emb
       FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
      WHERE gi.goal_id = $1
        AND NOT EXISTS (SELECT 1 FROM interactions i WHERE i.user_id = $2 AND i.goal_id = $1
                          AND i.item_id = ci.id AND i.kind IN ('view', 'skip', 'report'))
        AND ($3::text IS NULL OR coalesce(gi.topic, ci.topic) = $3)
        AND (NOT $4 OR ci.published_at > now() - interval '30 days')
      ORDER BY gi.relevance DESC, ci.canonical_url LIMIT 300`,
    [goalId, LOCAL_USER, filter.topic ?? null, filter.fresh ?? false],
  );
  const embeddings = new Map<string, number[]>();
  const cands = rows.map(({ emb, ...c }) => {
    if (emb) embeddings.set(c.id, JSON.parse(emb));
    return c;
  });

  const aff = await q<{ type: string; s: number }>(
    `SELECT ci.type, sum(CASE WHEN i.kind IN ('like','save','complete') THEN 1 WHEN i.kind = 'skip' THEN -1 ELSE 0 END)::float8 AS s
       FROM interactions i JOIN content_items ci ON ci.id = i.item_id
      WHERE i.user_id = $1 AND i.goal_id = $2 GROUP BY ci.type`,
    [LOCAL_USER, goalId],
  );
  const affinity = Object.fromEntries(aff.map((a) => [a.type, 0.5 + 0.5 * Math.tanh(a.s / 5)]));

  const stats = await topicActivity(goalId);
  const mastery = Object.fromEntries(stats.map((s) => [s.topic, masteryOf(s)]));
  const [goal] = await q<{ topics: StoredTopic[] }>(`SELECT topics FROM goals WHERE id = $1`, [goalId]);
  const topicOrder = [...(goal?.topics ?? [])].sort((a, b) => a.order - b.order).map((t) => t.name);

  const size = 20;
  const now = Date.now();
  const items = rankAndArrange(cands, affinity, { rng, size, mastery, embeddings, topicOrder }).map(
    (item): ItemCard => ({ kind: "item", item, score: score(item, affinity, now, mastery) }),
  );
  // Quizzes for this session's items (recall) + previously viewed items (review), minus ones already answered right.
  const quizzes = await q<{ id: string; item_id: string; question: string; choices: string[]; seen: Date | null }>(
    `SELECT DISTINCT ON (qq.item_id) qq.id, qq.item_id, qq.question, qq.choices, v.seen FROM quiz_questions qq
       LEFT JOIN (SELECT item_id, min(created_at) AS seen FROM interactions
              WHERE user_id = $1 AND goal_id = $2 AND kind = 'view' GROUP BY item_id) v ON v.item_id = qq.item_id
      WHERE (v.item_id IS NOT NULL OR qq.item_id = ANY($3::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM interactions a WHERE a.user_id = $1 AND a.quiz_id = qq.id AND a.kind = 'quiz_correct')
      ORDER BY qq.item_id, qq.id`,
    [LOCAL_USER, goalId, items.map((c) => c.item.id)],
  );
  quizzes.sort((a, b) => Number(b.seen != null) - Number(a.seen != null)); // older reviews ahead of new recall
  return interleave(
    items,
    quizzes.map((x): QuizCard => ({ kind: "quiz", quizId: x.id, itemId: x.item_id, question: x.question, choices: x.choices })),
    5,
    size,
  );
}
