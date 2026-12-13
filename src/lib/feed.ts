import { q } from "@/lib/db";
import { REL, goalWideStems, mmr, quizProblems, toolNamed, topicFits } from "@/lib/rag";
import { QUESTION_COLS } from "@/lib/interview";
import { savedSql } from "@/lib/board";
import { stripBreadcrumb } from "@/lib/connectors/curated";
import type { Animation, FeedCandidate, FeedCard, InterviewQuestion, Scene, StoredTopic } from "@/lib/types";

type ItemCard = Extract<FeedCard, { kind: "item" }>;
type QuizCard = Extract<FeedCard, { kind: "quiz" }>;
type AnimationCard = Extract<FeedCard, { kind: "animation" }>;
type QuestionCard = Extract<FeedCard, { kind: "question" }>;

/**
 * Lesson slot of an item: 0 concept → 1 visual (video, or anything with a step flow) → 2 example → 2.5 practice → 3 deep
 * → 4 news. Items stored before roles existed fall back on type.
 */
export function lessonSlot(c: FeedCandidate): number {
  if (c.type === "lesson") return 0;   // the lesson opens its topic; its own flow must not demote it to visual
  if (c.type === "practice") return 2.5;
  if (c.role === "visual" || c.type === "video" || (c.flow?.length ?? 0) > 0) return 1;
  const role = c.role ?? (c.type === "news" ? "news" : c.type === "paper" ? "deep" : "concept");
  return { concept: 0, visual: 1, example: 2, deep: 3, news: 4 }[role];
}

// ---- role relevance for job/interview goals ----
// Specialisations that contradict a role unless the role names them: in its title, or at least twice in the job text (a
// backend posting that says "work with the frontend team" once is still a backend role). Matched on item titles only.
// Domain data: one entry per role family, written as the family's own words plus its defining tools; extend it here.
export const SPECIALTIES: [string, RegExp][] = [
  ["frontend", /\b(front[- ]?end|css|html5?|react(?:\.?js)?|angular(?:js)?|vue(?:\.?js)?|web design|ui developer)\b/gi],
  ["backend", /\b(back[- ]?end|server[- ]side)\b/gi],
  ["mobile", /\b(android|ios|swiftui|kotlin|flutter|react native|mobile app\w*)\b/gi],
  ["accounting software", /\b(accounting (?:software|package|system)s?|bookkeeping|quickbooks|tally(?:\s?erp)?|erp)\b/gi],
  ["game development", /\b(unity3d|unity (?:game|engine)|unreal engine|game develop\w*|godot)\b/gi],
  ["embedded", /\b(embedded|firmware|microcontrollers?|arduino|fpga|verilog)\b/gi],
  ["visual design", /\b(figma|photoshop|illustrator|graphic design)\b/gi],
];
// ponytail: fixed cosine floor vs the goal's JD embedding (MiniLM: unrelated texts score ~0-0.15, same-field ones > 0.3);
// tune per model if good items get dropped.
export const ROLE_MIN_SIM = 0.2;

/** Sentences or lines that mention a pattern: "embedded firmware for microcontrollers" is one mention, not three. */
const mentions = (text: string, re: RegExp) => text.split(/[\n.!?;]+/).filter((sentence) => sentence.search(re) >= 0).length;

/** The specialisation an item's title belongs to that this role (title + job text) doesn't, else null. Pure. */
export function offRole(itemTitle: string, role: { title: string; job: string | null }): string | null {
  for (const [name, re] of SPECIALTIES) {
    if (!itemTitle.match(re)) continue;
    if (role.title.match(re) || mentions(role.job ?? "", re) >= 2) continue;
    return name;
  }
  return null;
}

/**
 * Role-relevance gate for job/interview goals: drop an item that belongs to a contradicting specialisation, or (not
 * curated: those are bare titles) whose embedding is far from the job description's (`jdSim`, null = unknown). Pure.
 */
export const roleRelevant = (it: { title: string; curated: boolean; jdSim: number | null }, role: { title: string; job: string | null }) =>
  !offRole(it.title, role) && (it.curated || it.jdSim === null || it.jdSim >= ROLE_MIN_SIM);

/** SQL fragment to identify content that teaches (has key points, quiz, flow, or is a lesson). */
export const teachesSql = (alias: string) =>
  `(${alias}.type = 'lesson'
     OR ${alias}.type = 'video'
     OR ${alias}.type = 'practice'
     OR ${alias}.type = 'article'
     OR ${alias}.type = 'news'
     OR ${alias}.type = 'resource'
     OR (${alias}.key_points IS NOT NULL AND array_length(${alias}.key_points, 1) > 0)
     OR (${alias}.flow IS NOT NULL)
     OR EXISTS (SELECT 1 FROM quiz_questions qz WHERE qz.item_id = ${alias}.id)
  )`;

const tokens = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Words of a description that say more than the title: its list path ("A > B: "), "Curated list:" and the title's own words removed. Pure. */
export const descriptionWords = (text: string | null, title: string) => {
  const own = new Set(tokens(title));
  return tokens(stripBreadcrumb(text ?? "", title)).filter((w) => !own.has(w)).length;
};
export const RESOURCE_MIN_WORDS = 8;

// Text that says nothing about the subject: scraped site chrome ("Skip to the main content", menus) and descriptions of
// where a link sits in a list rather than what it teaches ("listed under cloud resources", "in a section with additional
// subject details", "a collection of resources").
const BOILERPLATE = /^\s*(?:skip to\b|start here\b|sign (?:in|up)\b|log ?in\b|menu\b|cookies?\b|accept\b|javascript)|[▼▲►◄]/i;
const LIST_META = /\b(?:listed (?:under|in)|in (?:a|the) [\w\s-]{0,40}section|section (?:of|on|with)|additional subject details|(?:a|an) (?:collection|list) of [\w\s-]{0,40}(?:resources|links)|(?:a|an) (?:[\w-]+ ){0,3}resource(?:s)? (?:on|for|about|listed))\b/i;
// A bare section heading as a card title says nothing on its own.
const GENERIC_TITLE = /^(?:overview|introduction|resources?|links?|solutions?|interviews?|notes|references?|documentation|misc(?:ellaneous)?|other|more|home|index|readme|general|start here)$/i;
export const said = (s: string | null) => (s && !BOILERPLATE.test(s) && !LIST_META.test(s) ? s : null);

/**
 * A card with no learning content. Resource: a generic title, or fewer than 8 description words (about or summary, see
 * descriptionWords) once site chrome and list-position text are discounted. Others: no about/learn/key points and a
 * summary that is empty, site chrome or just repeats the title. Pure.
 */
export const isStub = (c: Pick<FeedCandidate, "title" | "summary" | "about" | "learn" | "keyPoints"> & { type?: string }) => {
  if (c.type === "resource") {
    return GENERIC_TITLE.test(c.title.trim()) || Math.max(descriptionWords(said(c.about), c.title), descriptionWords(said(c.summary), c.title)) < RESOURCE_MIN_WORDS;
  }
  const summary = (said(c.summary) ?? "").replace(/^curated list:?/i, "").replace(/[\s…:.\-–—]+/g, " ").trim().toLowerCase();
  const title = c.title.replace(/[\s…:.\-–—]+/g, " ").trim().toLowerCase();
  return !said(c.about) && !c.learn && !(c.keyPoints?.length) && (summary.split(" ").filter(Boolean).length < 4 || summary === title);
};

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

/**
 * Mastery comes only from recall: quiz answers and reveal-card got_it/not_yet (same weight). Views/scrolling never raise
 * it. Evidence × Laplace-smoothed accuracy, 0..1; no answers yet = 0.
 */
export const masteryOf = (s: { views?: number; correct: number; wrong: number; gotIt?: number; notYet?: number }) => {
  const right = s.correct + (s.gotIt ?? 0);
  const wrong = s.wrong + (s.notYet ?? 0);
  const answers = right + wrong;
  return answers ? Math.min(1, answers / 4) * ((right + 1) / (answers + 2)) : 0;
};

/** Registrable-ish domain for per-source caps ("www.cdc.gov" → "cdc.gov"). */
export const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const MAX_PER_DOMAIN = 3;
const MAX_RUN = 3; // never more than 3 cards of one topic in a row

/** The most cards of one topic in a row. */
const longestTopicRun = (cs: FeedCandidate[]) => cs.reduce((m, c, i) => {
  let n = 1;
  while (i - n >= 0 && cs[i - n].topic === c.topic) n++;
  return Math.max(m, n);
}, 0);

/** At most 1 curated card in every 4 (prefix-wise): adding one more curated to `sel` must keep the ratio. */
const curatedRoom = (sel: FeedCandidate[]) => sel.filter((c) => c.curated).length < Math.ceil((sel.length + 1) / 4);

/**
 * Pure session builder: score → MMR pick (topic quota keeps topics balanced, curated ≤ 1 in 4, weak topics boosted) →
 * ~exploreRate random picks from the rest; at most 3 cards per source domain → each topic's lesson ordered by lessonSlot
 * (concept → visual → example/deep → news) and served in chunks of at most 3, topics in curriculum order (round after
 * round) → within that order, no 3 consecutive cards of one type and no two curated cards within 4 positions, when
 * avoidable → the session opens on a non-curated concept card with key points when there is one.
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
  // Practice (hands-on exercises): only clearly relevant ones (vector sim alone), the best one per topic block.
  const practiceTopics = new Set<string | null>();
  const scored = cands
    .map((c) => ({ c, s: score(c, affinity, now, opts.mastery) }))
    .sort((a, b) => b.s - a.s)
    .filter(({ c }) => c.type !== "practice" || (c.relevance >= REL.VEC && !practiceTopics.has(c.topic) && !!practiceTopics.add(c.topic)));
  const k = scored.length > opts.size ? Math.round(opts.size * (opts.exploreRate ?? 0.2)) : 0;
  const quota = Math.ceil(opts.size / Math.max(1, new Set(scored.map((x) => x.c.topic)).size));
  const picked = mmr(scored, Math.min(opts.size, scored.length) - k, {
    score: (x) => x.s,
    vec: (x) => opts.embeddings?.get(x.c.id),
    lambda: REL.MMR_FEED,
    allow: (x, sel) =>
      sel.filter((p) => p.c.topic === x.c.topic).length < quota && (!x.c.curated || curatedRoom(sel.map((p) => p.c))) &&
      sel.filter((p) => domainOf(p.c.url) === domainOf(x.c.url)).length < MAX_PER_DOMAIN,
  }).map((x) => x.c);
  const rest = scored.filter((x) => !picked.includes(x.c)).map((x) => x.c);
  for (let i = 0; i < k; i++) {
    // Explore picks follow the same rules as MMR (topic quota, curated ratio, domain cap) whenever some card allows it.
    const domainOk = (c: FeedCandidate) => picked.filter((p) => domainOf(p.url) === domainOf(c.url)).length < MAX_PER_DOMAIN;
    const quotaOk = (c: FeedCandidate) => picked.filter((p) => p.topic === c.topic).length < quota;
    const ok = rest.filter((c) => (!c.curated || curatedRoom(picked)) && domainOk(c));
    const from = [ok.filter(quotaOk), rest.filter(quotaOk), ok, rest].find((xs) => xs.length)!;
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

  // Each topic's lesson: stable sort by slot (within a slot, pick/score order), then the diversity rules below.
  const arrange = (block: FeedCandidate[], out: FeedCandidate[] = []): FeedCandidate[] => {
    block = [...block];
    // The topic's lesson opens its block; seed it so the critical/type rules below can't push it down.
    const lead = block.findIndex((c) => c.type === "lesson");
    if (lead >= 0) out.push(block.splice(lead, 1)[0]);
    while (block.length) {
      const n = out.length;
      const blocked = n >= 2 && out[n - 1].type === out[n - 2].type ? out[n - 1].type : null;
      const spaced = (c: FeedCandidate) => !c.curated || !out.slice(-3).some((o) => o.curated);
      // A type with more than 2x the other cards left must be placed whenever allowed, or 3-in-a-row becomes unavoidable.
      const counts = new Map<string, number>();
      for (const c of block) counts.set(c.type, (counts.get(c.type) ?? 0) + 1);
      const critical = [...counts].find(([, m]) => m > 2 * (block.length - m))?.[0];
      const ok = (c: FeedCandidate) => c.type !== blocked && spaced(c);
      const prefs = [(c: FeedCandidate) => ok(c) && (!critical || c.type === critical), ok, spaced, (c: FeedCandidate) => c.type !== blocked];
      const i = prefs.map((f) => block.findIndex(f)).find((x) => x >= 0) ?? 0;
      out.push(block.splice(i, 1)[0]);
    }
    return out;
  };
  const lessons = keys.map((key) =>
    arrange(groups.get(key)!.map((c, i) => ({ c, i })).sort((a, b) => lessonSlot(a.c) - lessonSlot(b.c) || a.i - b.i).map((x) => x.c)));
  // Several topics: at most MAX_RUN cards of one topic in a row — lessons served in chunks, topics round-robin.
  const out: FeedCandidate[] = [];
  for (let r = 0; lessons.some((l) => l.length > r * MAX_RUN); r++) {
    for (const l of lessons) out.push(...l.slice(r * MAX_RUN, (r + 1) * MAX_RUN));
  }
  // Chunk boundaries can create 3-of-a-type or close curated cards: swap with a later card of the same topic if that fixes it.
  const bad = (i: number) => (i >= 2 && out[i].type === out[i - 1].type && out[i].type === out[i - 2].type) ||
    (out[i].curated && out.slice(Math.max(0, i - 3), i).some((o) => o.curated));
  for (let i = 2; i < out.length; i++) {
    if (!bad(i)) continue;
    for (let j = i + 1; j < Math.min(out.length, i + MAX_RUN + 1); j++) {
      if (out[j].topic !== out[i].topic) continue;
      [out[i], out[j]] = [out[j], out[i]];
      if (!bad(i)) break;
      [out[i], out[j]] = [out[j], out[i]];
    }
  }
  // Never open a session on a bare curated link: lead with a concept card that has key points (or any card with them),
  // the first one whose move doesn't lengthen a topic run.
  if (!out.length || (!out[0].curated && out[0].keyPoints.length)) return out;
  const run = longestTopicRun(out);
  for (const pref of [(c: FeedCandidate) => !c.curated && c.keyPoints.length > 0 && lessonSlot(c) === 0, (c: FeedCandidate) => !c.curated && c.keyPoints.length > 0]) {
    for (let i = 1; i < out.length; i++) {
      if (!pref(out[i])) continue;
      const moved = [out[i], ...out.slice(0, i), ...out.slice(i + 1)];
      if (longestTopicRun(moved) <= run) return moved;
    }
  }
  return out;
}

/** Put each topic's animation in its lesson's visual slot: after the block's leading concept cards. Pure. */
export function withAnimations(items: ItemCard[], animations: Animation[]): (ItemCard | AnimationCard)[] {
  const out: (ItemCard | AnimationCard)[] = [];
  const pending = new Map(animations.map((a) => [a.topic, a]));
  items.forEach((it, i) => {
    const topic = it.item.topic;
    const anim = topic === null ? undefined : pending.get(topic);
    const nextSameTopic = items[i + 1]?.item.topic === topic;
    if (anim && lessonSlot(it.item) >= 1) {
      out.push({ kind: "animation", animation: anim });
      pending.delete(topic!);
    }
    out.push(it);
    if (anim && pending.has(topic!) && !nextSameTopic) {
      out.push({ kind: "animation", animation: anim }); // block was all concept cards
      pending.delete(topic!);
    }
  });
  return out;
}

/**
 * Quiz (retrieval practice) at the end of each topic block that had ≥2 cards since the last quiz, or after every
 * `every` item cards. Stops after `sessionSize` item cards (animation cards don't count) and appends session_end.
 */
export function interleave(cards: (ItemCard | AnimationCard)[], quizzes: QuizCard[], every = 5, sessionSize = 20): FeedCard[] {
  const out: FeedCard[] = [];
  const items = cards.filter((c): c is ItemCard => c.kind === "item").slice(0, sessionSize);
  const lastShown = cards.indexOf(items.at(-1)!);
  const shown = lastShown < 0 ? [] : cards.slice(0, lastShown + 1);
  const upcoming = new Set(items.map((c) => c.item.id));
  const pool = [...quizzes];
  let viewed = 0;
  let quizzed = 0;
  let since = 0;
  for (let k = 0; k < shown.length; k++) {
    const card = shown[k];
    out.push(card);
    if (card.kind !== "item") continue;
    // A topic's trailing animation belongs to its lesson: show it before that lesson's quiz.
    while (shown[k + 1]?.kind === "animation" && (shown[k + 1] as AnimationCard).animation.topic === card.item.topic) out.push(shown[++k]);
    viewed++;
    since++;
    upcoming.delete(card.item.id);
    const next = shown.slice(k + 1).find((c): c is ItemCard => c.kind === "item");
    const blockEnd = !next || next.item.topic !== card.item.topic;
    if (!(since >= every || (blockEnd && since >= 2))) continue;
    // 1) due review from an earlier session (spaced repetition), 2) recall of what was just seen (so a first
    // session still quizzes), 3) anything already passed. Never quiz an item the user hasn't reached yet.
    const inSession = (id: string) => items.some((c) => c.item.id === id);
    const recent = new Set(items.slice(Math.max(0, viewed - since), viewed).map((c) => c.item.id));
    const picks = [(q: QuizCard) => !inSession(q.itemId), (q: QuizCard) => recent.has(q.itemId), (q: QuizCard) => !upcoming.has(q.itemId)];
    const j = picks.map((f) => pool.findIndex(f)).find((x) => x >= 0) ?? -1;
    if (j < 0) continue;
    out.push(pool.splice(j, 1)[0]);
    quizzed++;
    since = 0;
  }
  out.push({ kind: "session_end", viewed, quizzed });
  return out;
}

/** FeedCandidate columns except `topic` and `relevance` (callers choose those). */
export const ITEM_COLS = `ci.id, ci.type, ci.title, ci.summary, ci.canonical_url AS url, ci.external_id AS "externalId",
  ci.source, ci.difficulty, ci.quality, ci.curated, ci.license, ci.about, ci.learn, ci.key_points AS "keyPoints", ci.flow, ci.role,
  to_char(ci.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "publishedAt"`;

/** Per goal topic: interaction counts behind masteryOf (+ distinct items viewed). Interview answers count as got_it/not_yet. */
export async function topicActivity(goalId: string) {
  return q<{ topic: string; views: number; viewed: number; correct: number; wrong: number; gotIt: number; notYet: number }>(
    `SELECT topic, sum(views)::int AS views, sum(viewed)::int AS viewed, sum(correct)::int AS correct, sum(wrong)::int AS wrong,
            sum("gotIt")::int AS "gotIt", sum("notYet")::int AS "notYet" FROM (
     SELECT gi.topic,
            count(*) FILTER (WHERE i.kind = 'view')::int AS views,
            count(DISTINCT gi.item_id) FILTER (WHERE i.kind = 'view')::int AS viewed,
            count(*) FILTER (WHERE i.kind = 'quiz_correct')::int AS correct,
            count(*) FILTER (WHERE i.kind = 'quiz_wrong')::int AS wrong,
            count(*) FILTER (WHERE i.kind = 'got_it')::int AS "gotIt",
            count(*) FILTER (WHERE i.kind = 'not_yet')::int AS "notYet"
       FROM interactions i
       LEFT JOIN quiz_questions qq ON qq.id = i.quiz_id
       JOIN goal_items gi ON gi.goal_id = i.goal_id AND gi.item_id = coalesce(i.item_id, qq.item_id)
      WHERE i.user_id = (SELECT user_id FROM goals WHERE id = $1) AND i.goal_id = $1 AND gi.topic IS NOT NULL
      GROUP BY gi.topic
     UNION ALL
     SELECT iq.topic, 0, 0, 0, 0, count(*) FILTER (WHERE i.kind = 'confident'), count(*) FILTER (WHERE i.kind = 'practice_again')
       FROM interactions i JOIN interview_questions iq ON iq.id = i.question_id
      WHERE i.user_id = (SELECT user_id FROM goals WHERE id = $1) AND i.goal_id = $1
      GROUP BY iq.topic) x
     GROUP BY topic`,
    [goalId],
  );
}

/** GET /api/goals/[id] topicStats, in curriculum order (no embeddings). */
export async function topicStats(goalId: string, topics: Pick<StoredTopic, "name" | "order">[]) {
  const [activity, counts] = await Promise.all([
    topicActivity(goalId),
    q<{ topic: string; n: number }>(`SELECT topic, count(*)::int AS n FROM goal_items WHERE goal_id = $1 AND topic IS NOT NULL GROUP BY topic`, [goalId]),
  ]);
  return [...topics].sort((a, b) => a.order - b.order).map((t) => {
    const a = activity.find((x) => x.topic === t.name);
    return {
      name: t.name, order: t.order, items: counts.find((x) => x.topic === t.name)?.n ?? 0, viewed: a?.viewed ?? 0,
      mastery: a ? masteryOf(a) : 0,
    };
  });
}

export type FeedFilter = { topic?: string; fresh?: boolean; review?: boolean };

/**
 * A session for a goal. Default: unseen cards (not viewed/reported; a skip only lowers its type's affinity, since fast
 * flipping with Next skips cards the user never really saw). `saved` is the latest save/unsave across all goals, as on
 * the Board. review: already-seen cards (not reported), weakest topics first, with their quizzes. topic / fresh narrow
 * either.
 */
export async function getFeed(goalId: string, rng = Math.random, filter: FeedFilter = {}): Promise<FeedCard[]> {
  // A goal's progress is its owner's (routes check the caller owns the goal).
  const [{ owner } = { owner: "" }] = await q<{ owner: string }>(`SELECT user_id AS owner FROM goals WHERE id = $1`, [goalId]);
  // One pass over this goal's interactions (seen flags + latest like/unlike) instead of per-row subqueries;
  // embeddings are serialized only for the ≤300 picked rows, after the sort (vector → text before a sort was ~6x slower).
  const latest = (a: string, b: string) => `(array_agg(kind ORDER BY created_at DESC, id DESC) FILTER (WHERE kind IN ('${a}', '${b}')))[1] = '${a}'`;
  const [rows, aff, stats, [goal], animations] = await Promise.all([
    q<FeedCandidate & { emb: string | null; listPath: string | null }>(
      `WITH me AS (
         SELECT item_id, bool_or(kind = 'view') AS viewed, bool_or(kind = 'report') AS reported,
                bool_or(kind IN ('view', 'report')) AS hidden, ${latest("like", "unlike")} AS liked
           FROM interactions WHERE user_id = $2 AND goal_id = $1 AND item_id IS NOT NULL GROUP BY item_id),
       picked AS (
         SELECT gi.item_id, gi.relevance, coalesce(gi.topic, ci.topic) AS topic, ci.canonical_url,
                coalesce(me.liked, false) AS liked
           FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id LEFT JOIN me ON me.item_id = gi.item_id
          WHERE gi.goal_id = $1 AND ci.hidden_at IS NULL
            AND ${filter.review ? "coalesce(me.viewed, false) AND NOT coalesce(me.reported, false)" : "NOT coalesce(me.hidden, false)"}
            AND ($3::text IS NULL OR coalesce(gi.topic, ci.topic) = $3)
            AND (NOT $4 OR ci.published_at > now() - interval '30 days')
          ORDER BY gi.relevance DESC, ci.canonical_url LIMIT 300)
       SELECT ${ITEM_COLS}, p.topic, p.relevance, p.liked, ${savedSql("$2", "p.item_id")} AS saved, ci.embedding::text AS emb,
              CASE WHEN ci.curated AND ci.type = 'resource' THEN ci.topic END AS "listPath"
         FROM picked p JOIN content_items ci ON ci.id = p.item_id
        ORDER BY p.relevance DESC, p.canonical_url`,
      [goalId, owner, filter.topic ?? null, filter.fresh ?? false],
    ),
    q<{ type: string; s: number }>(
      `SELECT ci.type, sum(CASE WHEN i.kind IN ('like','save','complete') THEN 1 WHEN i.kind IN ('skip','unlike','unsave') THEN -1 ELSE 0 END)::float8 AS s
         FROM interactions i JOIN content_items ci ON ci.id = i.item_id
        WHERE i.user_id = $1 AND i.goal_id = $2 GROUP BY ci.type`,
      [owner, goalId],
    ),
    topicActivity(goalId),
    q<{ topics: StoredTopic[]; kind: string; title: string; context: string | null }>(`SELECT topics, kind, title, context FROM goals WHERE id = $1`, [goalId]),
    filter.fresh ? Promise.resolve([]) : goalAnimations(goalId),
  ]);
  // Interview questions (private, owner's): review = the ones marked "practice again"; else all not yet marked confident.
  const questions = filter.fresh ? [] : await q<InterviewQuestion>(
    `SELECT ${QUESTION_COLS} FROM interview_questions iq
       LEFT JOIN LATERAL (SELECT kind FROM interactions i WHERE i.question_id = iq.id AND i.user_id = $2
                            ORDER BY created_at DESC, id DESC LIMIT 1) last ON true
      WHERE iq.goal_id = $1 AND iq.user_id = $2 AND ($3::text IS NULL OR iq.topic = $3)
        AND ${filter.review ? "last.kind = 'practice_again'" : "last.kind IS DISTINCT FROM 'confident'"}
      ORDER BY iq.ord`,
    [goalId, owner, filter.topic ?? null],
  );
  const embeddings = new Map<string, number[]>();
  const hiring = goal?.kind === "job" || goal?.kind === "interview";
  // Items linked before the role/topic gates existed: off-role specialisations, items that fail their topic's gate
  // (homonyms, generic-word matches) and stub cards with nothing to learn never show.
  const topicOf = new Map((goal?.topics ?? []).map((t) => [t.name, t]));
  const goalWide = goalWideStems(goal?.topics ?? []);
  const goalText = `${goal?.title ?? ""}\n${goal?.context ?? ""}\n${(goal?.topics ?? []).map((t) => `${t.name} ${t.phrases.join(" ")}`).join("\n")}`;
  const cands = rows.filter((c) => {
    if (hiring && goal.context && offRole(c.title, { title: goal.title, job: goal.context })) return false;
    if (c.curated && !toolNamed(c.source, c.title, goalText, [c.about, c.learn, c.summary].filter(Boolean).join("\n"))) return false; // a tool the goal never names
    const t = c.topic === null ? undefined : topicOf.get(c.topic);
    // A curated list card's heading path (its stored topic) still counts for the topic gate; it is no longer in the summary.
    if (t && !topicFits(t, `${c.summary ?? ""} ${c.about ?? ""} ${c.listPath ?? ""}`, c.title, goalWide)) return false;
    return !isStub(c);
  }).map(({ emb, listPath: _path, ...c }) => {
    if (emb) embeddings.set(c.id, JSON.parse(emb));
    return { ...c, about: said(c.about) }; // a filler one-liner ("listed under…") gives way to the summary on the card
  });
  const affinity = Object.fromEntries(aff.map((a) => [a.type, 0.5 + 0.5 * Math.tanh(a.s / 5)]));
  const mastery = Object.fromEntries(stats.map((s) => [s.topic, masteryOf(s)]));
  // Review revisits the weakest topics first; a normal session follows the curriculum.
  const topicOrder = [...(goal?.topics ?? [])]
    .sort((a, b) => (filter.review ? (mastery[a.name] ?? 0) - (mastery[b.name] ?? 0) : 0) || a.order - b.order)
    .map((t) => t.name);

  const size = 20;
  const now = Date.now();
  const items = rankAndArrange(cands, affinity, { rng, size, mastery, embeddings, topicOrder }).map(
    (item): ItemCard => ({ kind: "item", item, score: score(item, affinity, now, mastery) }),
  );
  // Quizzes for this session's items (recall) + previously viewed items (review), minus ones already answered right.
  const quizzes = await q<{ id: string; item_id: string; question: string; choices: string[]; seen: Date | null }>(
    `SELECT DISTINCT ON (qq.item_id) qq.id, qq.item_id, qq.question, qq.choices, v.seen FROM quiz_questions qq
       JOIN content_items ci ON ci.id = qq.item_id AND ci.hidden_at IS NULL
       LEFT JOIN (SELECT item_id, min(created_at) AS seen FROM interactions
              WHERE user_id = $1 AND goal_id = $2 AND kind = 'view' GROUP BY item_id) v ON v.item_id = qq.item_id
      WHERE (v.item_id IS NOT NULL OR qq.item_id = ANY($3::uuid[]))
        AND ($4 OR NOT EXISTS (SELECT 1 FROM interactions a WHERE a.user_id = $1 AND a.quiz_id = qq.id AND a.kind = 'quiz_correct'))
      ORDER BY qq.item_id, qq.id`,
    [owner, goalId, items.map((c) => c.item.id), filter.review ?? false],
  );
  quizzes.sort((a, b) => Number(b.seen != null) - Number(a.seen != null)); // older reviews ahead of new recall
  // Quizzes stored before the MCQ rules (text-bound, multi-answer, meta distractors) never show; the answer index isn't
  // selected here, so only the question/choice checks apply.
  const quizCards = quizzes.filter((x) => !quizProblems({ question: x.question, choices: x.choices, answerIndex: -1 }).length).map((x): QuizCard => ({ kind: "quiz", quizId: x.id, itemId: x.item_id, question: x.question, choices: x.choices }));
  const anims = animations.filter((a) => !filter.topic || a.topic === filter.topic);
  // Job and interview goals practise first (retrieval before explanation); learning goals keep the lesson order.
  if (hiring) return interviewFirst(items, anims, quizCards, questions, size);
  return withQuestions(interleave(withAnimations(items, anims), quizCards, 5, size), questions);
}

/** Loose questions (no topic block of their own) in round-robin over categories, stories first: a session mixes them. */
const LOOSE_ORDER: InterviewQuestion["category"][] = ["behavioral", "resume", "system_design", "role", "technical"];
const STOP = new Set(["and", "the", "for", "with", "basics", "your", "how", "what", "design", "system", "systems"]);
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));

/**
 * Interview-first session for job/interview goals (Dunlosky 2013: practice testing beats rereading). Each topic block, in
 * the ranked order: an interview question for the topic (else a recall quiz on one of the block's cards) → the concept
 * and visual cards that explain it (a block without one promotes its best card, so system design questions are always
 * followed by an explanation) → the topic's animation → hands-on practice → a second quiz/question (the drill) → at most
 * one reading card. A system design question joins the block whose topic shares a word with it (e.g. caching). Loose
 * questions (behavioral, resume, role, other system design) are spread one after each block, stories first, with room
 * kept for at least two, then the rest; at most `maxQuestions` in all. Then due reviews (≤ 2) and session_end. Pure.
 */
export function interviewFirst(
  items: ItemCard[], animations: Animation[], quizzes: QuizCard[], questions: InterviewQuestion[], sessionSize = 20, maxQuestions = 8,
): FeedCard[] {
  const shown = items.slice(0, sessionSize);
  const blocks = new Map<string | null, ItemCard[]>();
  for (const c of shown) blocks.set(c.item.topic, [...(blocks.get(c.item.topic) ?? []), c]);
  const topics = [...blocks.keys()].filter((t): t is string => t !== null);
  const home = (x: InterviewQuestion): string | null => {
    if (topics.includes(x.topic)) return x.topic;
    if (x.category !== "system_design") return null;
    const qw = words(x.question);
    return topics.find((t) => [...words(t)].some((w) => qw.has(w))) ?? null;
  };
  const topical = questions.filter((x) => home(x) !== null);
  const loose = LOOSE_ORDER.map((c) => questions.filter((x) => home(x) === null && x.category === c));
  const looseQs: InterviewQuestion[] = [];
  for (let i = 0; loose.some((l) => l[i]); i++) for (const l of loose) if (l[i]) looseQs.push(l[i]);
  const reserved = Math.min(2, looseQs.length, maxQuestions);
  const pool = [...quizzes];
  const anims = new Map(animations.map((a) => [a.topic, a]));
  let asked = 0;
  const card = (question: InterviewQuestion): QuestionCard => (asked++, { kind: "question", question });
  const question = (topic: string): QuestionCard | null => {
    const i = asked < maxQuestions - reserved ? topical.findIndex((x) => home(x) === topic) : -1;
    return i < 0 ? null : card(topical.splice(i, 1)[0]);
  };
  const nextLoose = (): QuestionCard | null => (asked < maxQuestions && looseQs.length ? card(looseQs.shift()!) : null);
  const quiz = (ok: (itemId: string) => boolean): QuizCard | null => {
    const i = pool.findIndex((x) => ok(x.itemId));
    return i < 0 ? null : pool.splice(i, 1)[0];
  };
  const out: FeedCard[] = [];
  for (const [topic, block] of blocks) {
    const ids = new Set(block.map((c) => c.item.id));
    const inBlock = (id: string) => ids.has(id);
    const drill = block.filter((c) => !c.item.curated && c.item.type === "practice");
    let concept = block.filter((c) => !c.item.curated && lessonSlot(c.item) < 2);
    if (!concept.length) concept = block.filter((c) => !drill.includes(c)).slice(0, 1); // never a question with nothing to learn from
    const reading = block.filter((c) => !concept.includes(c) && !drill.includes(c)).slice(0, 1);
    const lead = (topic !== null ? question(topic) : null) ?? quiz(inBlock);
    const anim = topic !== null ? anims.get(topic) : undefined;
    const check = quiz(inBlock) ?? (topic !== null ? question(topic) : null);
    const lesson: (FeedCard | null)[] = [lead, ...concept, anim ? { kind: "animation", animation: anim } : null, ...drill, check, ...reading, nextLoose()];
    out.push(...lesson.filter((c): c is FeedCard => c !== null));
  }
  const inSession = new Set(shown.map((c) => c.item.id));
  for (let n = 0; n < 2; n++) {
    const review = quiz((id) => !inSession.has(id));
    if (review) out.push(review);
  }
  for (let c = nextLoose(); c; c = nextLoose()) out.push(c);
  for (const x of topical) if (asked < maxQuestions) out.push(card(x));
  out.push({ kind: "session_end", viewed: out.filter((c) => c.kind === "item").length, quizzed: out.filter((c) => c.kind === "quiz").length });
  return out;
}

/**
 * Interview questions into a session: up to `perTopic` after each topic block (its concept/visual cards, animation and
 * quiz), the rest (behavioral, resume, role, or topics with no cards) before session_end; at most `max` in all. Pure.
 */
export function withQuestions(cards: FeedCard[], questions: InterviewQuestion[], max = 6, perTopic = 2): FeedCard[] {
  if (!questions.length) return cards;
  const pending = [...questions];
  let left = max;
  const take = (topic: string | null, n: number): QuestionCard[] => {
    const out: QuestionCard[] = [];
    for (let i = 0; i < pending.length && out.length < Math.min(n, left); ) {
      if (topic === null || pending[i].topic === topic) out.push({ kind: "question", question: pending.splice(i, 1)[0] });
      else i++;
    }
    left -= out.length;
    return out;
  };
  const out: FeedCard[] = [];
  for (let k = 0; k < cards.length; k++) {
    const c = cards[k];
    if (c.kind === "session_end") out.push(...take(null, left));
    out.push(c);
    if (c.kind !== "item" || c.item.topic === null) continue;
    // The block's own animation/quiz cards stay with it; the questions go after them, unless the topic continues.
    let j = k + 1;
    while (cards[j] && (cards[j].kind === "animation" || cards[j].kind === "quiz")) j++;
    const next = cards[j];
    if (next?.kind === "item" && next.item.topic === c.item.topic) continue;
    out.push(...cards.slice(k + 1, j), ...take(c.item.topic, perTopic));
    k = j - 1;
  }
  return out;
}

type AnimRow = { id: string; topic: string; title: string; scene: Scene; render_status: string };
const toAnimation = (r: AnimRow): Animation => ({
  id: r.id, topic: r.topic, title: r.title, scene: r.scene, videoUrl: r.render_status === "ready" ? `/api/animations/${r.id}/video` : null,
});

/** Latest animation per topic for a goal. */
export async function goalAnimations(goalId: string): Promise<Animation[]> {
  const rows = await q<AnimRow>(
    `SELECT DISTINCT ON (topic) id, topic, title, scene, render_status FROM animations WHERE goal_id = $1 ORDER BY topic, created_at DESC`,
    [goalId],
  );
  return rows.map(toAnimation);
}

/**
 * Why a session has no item cards, for the UI's empty state: "empty" (nothing linked yet / nothing seen to review),
 * "none_fresh" (fresh=1 but nothing published in 30 days), "all_seen" (everything already viewed). "no_goal" → 404.
 */
export async function feedReason(userId: string, goalId: string, filter: FeedFilter = {}): Promise<"empty" | "all_seen" | "none_fresh" | "no_goal"> {
  const [g] = await q<{ items: number; fresh: number; seen: number }>(
    `SELECT (SELECT count(*)::int FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
              WHERE gi.goal_id = g.id AND ($2::text IS NULL OR coalesce(gi.topic, ci.topic) = $2)) AS items,
            (SELECT count(*)::int FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
              WHERE gi.goal_id = g.id AND ($2::text IS NULL OR coalesce(gi.topic, ci.topic) = $2)
                AND ci.published_at > now() - interval '30 days') AS fresh,
            (SELECT count(DISTINCT item_id)::int FROM interactions WHERE user_id = $3 AND goal_id = g.id AND kind = 'view') AS seen
       FROM goals g WHERE g.id = $1 AND g.user_id = $3`,
    [goalId, filter.topic ?? null, userId],
  );
  if (!g) return "no_goal";
  if (!g.items) return "empty";
  if (filter.review) return g.seen ? "all_seen" : "empty";
  if (filter.fresh && !g.fresh) return "none_fresh";
  return "all_seen";
}
