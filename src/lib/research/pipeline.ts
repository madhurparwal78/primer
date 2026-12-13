import { z } from "zod";
import { currentAi } from "@/lib/ai-settings";
import { config } from "@/lib/config";
import { readPage } from "@/lib/connectors/crawl";
import { q, pool, toVec } from "@/lib/db";
import { embed, cosine } from "@/lib/embed";
import { llmObject, llmText, type LlmCall, type LlmTask } from "@/lib/llm";
import { canonicalUrl } from "@/lib/url";
import { cached } from "@/lib/cache";
import { fetchArxiv } from "@/lib/connectors/arxiv";
import { fetchHn } from "@/lib/connectors/hn";
import { fetchYoutube, fetchYoutubeExplainers } from "@/lib/connectors/youtube";
import { fetchSearxng } from "@/lib/connectors/searxng";
import { fetchWikipedia, wikiLessonSource, type LessonSource } from "@/lib/connectors/wikipedia";
import { ensureLessons } from "@/lib/lesson";
import {
  REL, terms, topicText, lexicalMatch, isRelevant, normalizeQuality, normalizeLevel, extractiveSummary, groundedQuiz, groundedSummary, groundedPoints, groundedFlow, STYLE, fallbackCard, oneLine, fanOut, mmr, cleanTopicName,
  normalizeRole, cleanObjectives, isResearchyTopic, sourceBoost, cleanSourceText, gateCard, stripEmoji, humanSources, cleanTitle,
  isBlockedUrl, nameTheSource, goalWideStems, toolNamed, topicFits, MCQ_RULES,
  type Quiz,
} from "@/lib/rag";
import { createTopicAnimations } from "@/lib/animate";
import { pregenDeepDives } from "@/lib/deepdive";
import { roleRelevant, teachesSql } from "@/lib/feed";
import { createInterviewQuestions } from "@/lib/interview";
import { withQuestionLock } from "@/lib/research/questions-job";
import { blueprintPlanText, getBlueprint, goalProfile, prepTopics } from "@/lib/blueprints";
import { getProfile } from "@/lib/profile";
import type { CardRole, ConnectorName, Level, LlmUsage, RawItem, ResearchPlan, ResearchProgress, ResearchTrace, StoredTopic } from "@/lib/types";

/** `fresh`: only recent results ("new this month"); connectors without a notion of recency ignore it. */
type Fetcher = (q: string, opts?: { fresh?: boolean }) => Promise<RawItem[]>;
const CONNECTORS: ConnectorName[] = ["wikipedia", "arxiv", "hn", "youtube", "searxng"];
const FRESH_DAYS = 30;
const isRecent = (c: Candidate) => !!c.it.publishedAt && Date.now() - Date.parse(c.it.publishedAt) < FRESH_DAYS * 86_400_000;
// Deterministic order everywhere: equal similarities fall back to the URL.
const bySim = (a: Candidate, b: Candidate) => b.sim - a.sim || a.url.localeCompare(b.url);

// Lenient on purpose: small local models drift from the schema; code normalizes instead of failing the run.
export const PlanSchema = z.object({
  topics: z.array(z.object({ name: z.string(), phrases: z.array(z.string()).optional(), objectives: z.array(z.string()).optional() })),
  academic: z.boolean().optional(),
});
export const EnrichSchema = z.object({
  items: z.array(
    z.object({
      index: z.number(),
      summary: z.string().optional(),
      topic: z.string().optional(),
      difficulty: z.string().optional(),
      quality: z.number().optional(),
      about: z.string().optional(),
      learn: z.string().optional(),
      keyPoints: z.array(z.string()).optional(),
      flow: z.array(z.string()).nullable().optional(),
      role: z.string().optional(),
      quiz: z
        .object({ question: z.string(), choices: z.array(z.string()), answerIndex: z.number(), explanation: z.string().optional() })
        .nullable()
        .optional(),
    }),
  ),
});

export const CuratedSchema = z.object({
  items: z.array(z.object({ index: z.number(), about: z.string().optional(), learn: z.string().optional() })),
});

export const RUN_FAILED = "Research stopped early. What was found so far is saved; try again in a few minutes.";

export const SYSTEM =
  "You are an expert teacher and research assistant building a learning feed. Respond only with JSON matching the schema. " +
  "Summaries and quiz questions must be grounded ONLY in the provided text; never invent facts. " +
  // ponytail: terse-output rule (idea from JuliusBrussee/caveman) — output tokens are the expensive ones.
  "Be terse: no preamble, no filler words, no restating the input. Short plain sentences. Omit optional fields rather than padding them.";

// existingId: a stored link-only library item whose page was read, enriched in place (UPDATE) instead of inserted.
type Candidate = { url: string; it: RawItem; vec: number[]; topic: string; sim: number; existingId?: string };
// ponytail: 3 link-only library items per topic get their page read; raise once fetching is cheaper.
const UPGRADE_PER_TOPIC = 3;
type Card = { about: string | null; learn: string | null; keyPoints: string[]; flow: string[] | null; role: CardRole | null };
type Row = Card & { c: Candidate; summary: string; topic: string; difficulty: Level; quality: number; quiz: Quiz | null };

export { nameTheSource } from "@/lib/rag";

export function cleanTopics(raw: z.infer<typeof PlanSchema>["topics"]): ResearchPlan["topics"] {
  const seen = new Set<string>();
  const out: ResearchPlan["topics"] = [];
  for (const t of raw) {
    const name = cleanTopicName(t.name);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const phrases = [...new Set((t.phrases ?? []).map((p) => p.trim()).filter(Boolean))].slice(0, 2);
    const objectives = cleanObjectives(t.objectives);
    out.push({ name, phrases: phrases.length ? phrases : [name], ...(objectives.length ? { objectives } : {}) });
  }
  return out.slice(0, 6);
}

/** ENRICH prompt for one batch (exported for diagnostics/tests). */
export function enrichPrompt(goal: { title: string; level: string }, topics: Pick<StoredTopic, "name" | "objectives">[], items: Pick<RawItem, "title" | "text">[]): string {
  return (
    `Goal: ${goal.title} (${goal.level})\nTopics and learning objectives:\n` +
      topics.map((t) => `- ${t.name}${t.objectives?.length ? `: ${t.objectives.join("; ")}` : ""}`).join("\n") + "\n" +
      `Act as the learner's teacher. For EVERY item give: index, summary (<=60 words, only from its text), topic (one of ` +
      `the topics), difficulty (beginner|intermediate|advanced), quality 0..1 for this goal, about (one line: what it is ` +
      `about), learn (one line starting with a verb, aligned to the topic's objectives: what the learner can do/know ` +
      `after it), keyPoints (2-4 short standalone facts or ideas from its text that serve the objectives, each <=160 ` +
      `chars), flow (the item's process as 3-6 ordered short steps in its own words, each <=90 chars, whenever it describes ` +
      `HOW something happens or is done: a mechanism, cycle, sequence of stages, procedure, recipe, life cycle or chain of ` +
      `events — most science, engineering, cooking and history items do; null only if it has no sequence at all), role (concept = explains an idea; visual = mostly a diagram/video/animation; ` +
      `example = worked example or hands-on how-to; deep = long/advanced/reference; news = recent event or announcement), ` +
      `and a multiple-choice quiz (3-4 choices) whose facts come from the text, or null. ${MCQ_RULES} Ignore site navigation, login/account, ` +
      `cookie, newsletter, ads and marketing text; use only the learning content. If an item has no learning content, ` +
      `set its quality to 0. ${STYLE}\n\n` +
      items.map((it, i) => `#${i} ${it.title}\n${it.text.replace(/\s+/g, " ")}`).join("\n\n")
  );
}

export async function runResearch(runId: string, opts?: {
  fetchers?: Partial<Record<ConnectorName, Fetcher>>;
  lessonSource?: (t: StoredTopic, fits: (title: string, text: string) => boolean) => Promise<LessonSource | null>;
}): Promise<void> {
  const usage: LlmUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const trace: ResearchTrace = {
    animations: 0, manimQueued: 0, rounds: 0, coverageBefore: {}, coverageAfter: {}, fetched: {}, academic: true, skipped: [], reflected: [], enriched: 0, fallback: 0,
    curatedEnriched: 0, llmCalls: 0, budgetExhausted: false, junkDropped: 0, deepdivesQueued: 0,
    lessons: 0, upgraded: 0,
  };
  const budgetLeft = () => usage.calls < config.MAX_LLM_CALLS;
  const llmTextCounted = async (task: LlmTask, system: string, messages: Parameters<typeof llmText>[2]): Promise<string> => {
    usage.calls++;
    const r = await llmText(task, system, messages);
    usage.inputTokens += r.usage.inputTokens;
    usage.outputTokens += r.usage.outputTokens;
    return r.text;
  };
  const llm: LlmCall = async (schema, task, prompt) => {
    usage.calls++; // a failed call still spends budget
    const r = await llmObject(schema, task, SYSTEM, prompt);
    usage.inputTokens += r.usage.inputTokens;
    usage.outputTokens += r.usage.outputTokens;
    return r.output;
  };

  // Atomic claim: a duplicate delivery (or a run already reaped/finished) is a no-op, so the budget is never spent twice.
  const [run] = await q<{ goal_id: string }>(
    `UPDATE research_runs SET status = 'running', started_at = now() WHERE id = $1 AND status = 'queued' RETURNING goal_id`,
    [runId],
  );
  if (!run) return;

  // Live progress for the UI: stage changes always write; same-stage updates at most once per second.
  let progress: ResearchProgress | null = null;
  let lastWrite = 0;
  let topicCount = 0;
  const report = async (stage: ResearchProgress["stage"], message: string, done?: number, total?: number) => {
    if (stage === progress?.stage && Date.now() - lastWrite < 1000) return;
    lastWrite = Date.now();
    progress = {
      stage, message, done, total, fetched: { ...trace.fetched }, sourcesHuman: humanSources(trace.fetched), llmCalls: usage.calls,
      llmBudget: config.MAX_LLM_CALLS, round: trace.rounds, topics: topicCount, updatedAt: new Date().toISOString(),
    };
    // items = linked so far, counted in the same statement (the goal page refreshes when it changes)
    await q(
      `UPDATE research_runs r SET progress = $2::jsonb || jsonb_build_object('items', (SELECT count(*) FROM goal_items gi WHERE gi.goal_id = r.goal_id))
        WHERE id = $1`,
      [runId, JSON.stringify(progress)],
    );
  };

  try {
    const [goal] = await q<{
      id: string; user_id: string; title: string; level: Level; formats: string[]; topics: StoredTopic[]; context: string | null; academic: boolean | null;
      kind: "learn" | "job" | "interview"; resume_text: string | null;
    }>(
      `SELECT id, user_id, title, level, formats, topics, context, academic, kind, resume_text FROM goals WHERE id = $1`,
      [run.goal_id],
    );
    await report("planning", "Planning topics");

    // PLAN (skipped when the goal already has a plan — re-runs go straight to retrieve/act/reflect).
    let topics = goal.topics;
    let academic = goal.academic ?? true;
    const hadPlan = topics.length > 0 && topics.every((t) => t.phrases?.length);
    // Job and interview goals plan interview-first from the role x level blueprint (the user's profile, else inferred).
    const hiring = goal.kind === "job" || goal.kind === "interview";
    const profile = hiring ? goalProfile(goal, await getProfile(goal.user_id)) : null;
    const blueprint = profile && getBlueprint(profile.roleFamily, profile.level, profile.region, goal.context?.split("\n").find((l) => l.trim()), goal.title, profile.roleTitle);
    if (!hadPlan && !budgetLeft()) {
      trace.budgetExhausted = true;
      topics = blueprint
        ? prepTopics(blueprint, 5).map((name, order) => ({ name, order, phrases: [name] }))
        : [{ name: goal.title, order: 0, phrases: [goal.title] }];
    } else if (!hadPlan) {
      const plan = await llm(
        PlanSchema,
        { task: "plan" },
        `Goal: ${goal.title}\nLevel: ${goal.level}\nPreferred formats: ${goal.formats.join(", ") || "any"}\n` +
          `The goal can be any subject (a craft, sport, language, hobby, history, science, a job skill…). Plan like a teacher: ` +
          `return up to 6 topics in prerequisite order (a topic never depends on a later one), sized for this level. For each ` +
          `topic give 2-3 measurable learning objectives that start with an action verb (Explain, Compute, Compare, Apply, ` +
          `Identify, Build…), and 1-2 short keyword search phrases (2-5 words, no quotes or operators) that would find good ` +
          `explanations, guides, articles or videos about it. Set academic to ` +
          `true only if research papers would genuinely help this learner (e.g. machine learning, physics), else false.` +
          (goal.context
            ? `\n\nThe learner is preparing for this job. Job description:\n"""\n${goal.context.slice(0, 4000)}\n"""\n` +
              `Derive the topics from the skills and technologies this job requires, most important first, and add one final ` +
              `topic named "Interview questions" whose phrases find interview questions for those skills ` +
              `(e.g. "<skill> interview questions").`
            : "") +
          (goal.kind === "interview" && goal.resume_text
            ? `\n\nThe learner's resume:\n"""\n${goal.resume_text.slice(0, 3000)}\n"""\n` +
              (goal.context
                ? `After the job's requirements, add a topic for a job skill the resume shows little evidence of, if any.`
                : `Derive the topics from the technologies and skills on this resume that an interviewer would probe, most ` +
                  `important first, and add one final topic named "Interview questions".`)
            : "") +
          (blueprint ? `\n\n${blueprintPlanText(blueprint)}` : ""),
      );
      const planned = cleanTopics(plan.topics);
      academic = plan.academic ?? true;
      await q(`UPDATE goals SET academic = $2 WHERE id = $1`, [goal.id, academic]);
      topics = (planned.length ? planned : [{ name: goal.title, phrases: [goal.title] }]).map((t, order) => ({ ...t, order }));
    }
    // Job goals always end with interview practice (curated interview lists match it from the library; its phrases search).
    if ((goal.context || goal.kind === "interview") && !topics.some((t) => /interview/i.test(t.name))) {
      const skill = topics[0]?.name ?? goal.title;
      const interview = { name: "Interview questions", phrases: [`${skill} interview questions`, "technical interview questions"], objectives: ["Answer common interview questions for this role"] };
      topics = [...topics.slice(0, 5), interview].map((t, order) => ({ ...t, order }));
    }
    const unembedded = topics.filter((t) => !t.embedding);
    if (unembedded.length) {
      const vecs = await embed(unembedded.map((t) => `${t.name}: ${goal.title}`));
      unembedded.forEach((t, i) => (t.embedding = vecs[i]));
    }
    topicCount = topics.length;
    const saveTopics = () => q(`UPDATE goals SET topics = $2::jsonb WHERE id = $1`, [goal.id, JSON.stringify(topics)]);
    await saveTopics();

    const link = async (rows: { id: string; topic: string; sim: number }[]): Promise<number> => {
      if (hiring && goal.context && rows.length) {
        // Role gate: off-role specialisations and items far from the job description never reach a job goal.
        const info = await q<{ id: string; title: string; curated: boolean; jd_sim: number | null }>(
          `SELECT ci.id, ci.title, ci.curated, 1 - (ci.embedding <=> g.embedding) AS jd_sim FROM content_items ci, goals g
            WHERE g.id = $1 AND ci.id = ANY($2::uuid[])`, [goal.id, rows.map((r) => r.id)]);
        const keep = new Set(info.filter((i) => roleRelevant({ ...i, jdSim: i.jd_sim }, { title: goal.title, job: goal.context })).map((i) => i.id));
        trace.roleDropped = (trace.roleDropped ?? 0) + rows.length - keep.size;
        rows = rows.filter((r) => keep.has(r.id));
      }
      if (!rows.length) return 0;
      const r = await q<{ inserted: boolean }>(
        `INSERT INTO goal_items (goal_id, item_id, topic, relevance, run_id)
         SELECT $1, u.id, u.topic, u.rel, $5 FROM unnest($2::uuid[], $3::text[], $4::real[]) AS u(id, topic, rel)
         ON CONFLICT (goal_id, item_id) DO UPDATE SET topic = EXCLUDED.topic, relevance = EXCLUDED.relevance
         RETURNING (xmax = 0) AS inserted`,
        [goal.id, rows.map((x) => x.id), rows.map((x) => x.topic), rows.map((x) => x.sim), runId],
      );
      return r.filter((x) => x.inserted).length;
    };
    const coverage = async (): Promise<Record<string, number>> => {
      const rows = await q<{ topic: string; n: number }>(
        // Only teaching cards cover a topic: link-only curated resources must not stop the web fetch and enrichment.
        `SELECT gi.topic, count(*)::int AS n FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
          WHERE gi.goal_id = $1 AND gi.topic IS NOT NULL AND ci.type <> 'lesson' AND ${teachesSql("ci")} GROUP BY gi.topic`,
        [goal.id],
      );
      return Object.fromEntries(topics.map((t) => [t.name, rows.find((r) => r.topic === t.name)?.n ?? 0]));
    };
    // Words in most topics ("python" across a Python job's plan) and the goal's own text (which tools it names).
    const goalWide = goalWideStems(topics);
    const goalText = `${goal.title}\n${goal.context ?? ""}\n${topics.map((t) => `${t.name} ${t.phrases.join(" ")}`).join("\n")}`;
    // Only topics the item passes the per-topic gate for (core term, homonyms, supervised/unsupervised) compete.
    const bestTopic = (vec: number[], text: string) => {
      let best: StoredTopic | undefined;
      let sim = -Infinity;
      for (const t of topics) {
        if (!topicFits(t, text, "", goalWide)) continue;
        const s = cosine(vec, t.embedding!);
        if (s > sim) [best, sim] = [t, s];
      }
      return best && isRelevant(sim, lexicalMatch(terms(topicText(best)), text)) ? { topic: best.name, sim } : null;
    };
    // New web cards are verified against their assigned topic: cosine >= HYBRID_VEC AND a shared topic term (name,
    // phrases, objectives). Stricter than library retrieval, where curated items are bare titles.
    const verifiedTopic = (vec: number[], text: string) => {
      const best = bestTopic(vec, text);
      const t = best && topics.find((x) => x.name === best.topic)!;
      return best && t && best.sim >= REL.HYBRID_VEC && lexicalMatch(terms(`${topicText(t)} ${(t.objectives ?? []).join(" ")}`), text) ? best : null;
    };

    // LESSONS: one grounded beginner lesson per topic, first in its block (cached per topic + level across goals).
    const fits = (t: StoredTopic) => (title: string, text: string) => topicFits(t, text, title, goalWide);
    const injectedWiki = opts?.fetchers?.wikipedia;
    const lessonSource = (t: StoredTopic) =>
      opts?.lessonSource ? opts.lessonSource(t, fits(t))
      : injectedWiki ? injectedWiki(t.name).then((xs) => xs.find((x) => fits(t)(x.title, x.text))).then((x) => (x ? { title: x.title, url: x.url, text: x.text, image: null } : null))
      : wikiLessonSource(t.name, fits(t)).then((s) => s ?? (t.phrases[0] && t.phrases[0] !== t.name ? wikiLessonSource(t.phrases[0], fits(t)) : null));
    const writeLessons = async (extra?: (t: StoredTopic) => { title: string; url: string; text: string } | null) => {
      await report("summarizing", "Writing a beginner lesson for each topic");
      try {
        // One call stays free for enrichment.
        trace.lessons = (trace.lessons ?? 0) + await ensureLessons({ goal, topics, runId, llm, callsLeft: () => config.MAX_LLM_CALLS - usage.calls - 1, source: lessonSource, extra });
      } catch (e) {
        console.warn("[research] lessons failed:", e);
      }
    };

    await report("library", "Searching the library");
    // RETRIEVE from the library per topic (hybrid: vector sim, or weaker sim + FTS topic-term match).
    const lib = new Map<string, { id: string; topic: string; sim: number }>();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // HNSW's default ef_search (40) returns < LIBRARY_K rows and misses out-of-distribution vectors.
      // ponytail: exact KNN scan (deterministic recall); fine to ~100k rows, then switch to SET LOCAL hnsw.ef_search/iterative_scan.
      await client.query("SET LOCAL enable_indexscan = off");
      for (const t of topics) {
        const { rows } = await client.query<{ id: string; sim: number; lex: boolean; text: string; source: string; title: string; curated: boolean; blurb: string }>(
          `SELECT id, source, title, curated, concat_ws(E'\\n', about, learn, summary) AS blurb, 1 - (embedding <=> $1::vector) AS sim,
                  title || ' ' || coalesce(summary, '') || CASE WHEN curated AND type = 'resource' THEN ' ' || coalesce(topic, '') ELSE '' END AS text,
                  search_tsv @@ replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery AS lex
             FROM content_items WHERE embedding IS NOT NULL AND hidden_at IS NULL
            ORDER BY embedding <=> $1::vector, canonical_url LIMIT $3`,
          [toVec(t.embedding!), topicText(t), REL.LIBRARY_K],
        );
        for (const r of rows) {
          if (r.curated && !toolNamed(r.source, r.title, goalText, r.blurb)) continue; // a tool the goal never names
          if (isRelevant(r.sim, r.lex) && topicFits(t, r.text, "", goalWide) && r.sim > (lib.get(r.id)?.sim ?? -1)) lib.set(r.id, { id: r.id, topic: t.name, sim: r.sim });
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    let linked = await link([...lib.values()]);

    // PREGEN: pre-write "Go deeper" articles in feed order — half the cap as soon as the goal is ready (>= 5 items, so a
    // learner starting mid-run finds articles), the rest when the run finishes. Never fails the run.
    let pregenQueued = 0;
    const maybePregen = async (final: boolean) => {
      const target = final ? config.DEEPDIVE_PREGEN : Math.ceil(config.DEEPDIVE_PREGEN / 2);
      if (pregenQueued >= target) return;
      try {
        if (!final && (await q<{ n: number }>(`SELECT count(*)::int AS n FROM goal_items WHERE goal_id = $1`, [goal.id]))[0].n < 5) return;
        pregenQueued += await pregenDeepDives(goal.id, target - pregenQueued);
        trace.deepdivesQueued = pregenQueued;
      } catch (e) {
        console.warn("[research] deep-dive pregen failed:", e);
      }
    };
    await maybePregen(false);
    let cov = await coverage();
    trace.coverageBefore = { ...cov };

    if (hadPlan && topics.every((t) => cov[t.name] >= config.TARGET_PER_TOPIC)) {
      await writeLessons();
      trace.coverageAfter = cov;
      await maybePregen(true);
      // Job goals researched before they got interview questions: write them now (a no-op once the goal has some).
      if (hiring) trace.questions = await withQuestionLock(goal.id, () => createInterviewQuestions({ goal, blueprint, userId: goal.user_id, topics, callsLeft: () => config.MAX_LLM_CALLS - usage.calls, llm }));
      trace.llmCalls = usage.calls;
      await report("done", `Linked ${linked} items from the library`);
      await q(
        `UPDATE research_runs SET status = 'succeeded', mode = 'library', items_linked = $2, llm_calls = $4, input_tokens = $5, output_tokens = $6,
                trace = $3, finished_at = now() WHERE id = $1`,
        [runId, linked, JSON.stringify(trace), usage.calls, usage.inputTokens, usage.outputTokens],
      );
      return;
    }

    const fetchers: Partial<Record<ConnectorName, Fetcher>> = {
      wikipedia: (q) => fetchWikipedia(q),
      arxiv: (q, o) => fetchArxiv(q, 10, o),
      hn: (q, o) => fetchHn(q, 10, o),
      ...(config.YOUTUBE_API_KEY ? { youtube: (q: string) => fetchYoutube(q) } : {}),
      ...(config.SEARXNG_URL ? { searxng: (q: string) => fetchSearxng(q) } : {}),
      ...opts?.fetchers,
    };
    trace.academic = academic;
    if (!academic) trace.skipped.push("arxiv");
    const enabled = CONNECTORS.filter((c) => fetchers[c] && (academic || c !== "arxiv"));
    // Level-aware mix: beginners get arXiv only for research-y topics.
    const arxivOk = (topic: string) => {
      const t = topics.find((x) => x.name === topic);
      return goal.level !== "beginner" || isResearchyTopic(`${topic} ${(t?.objectives ?? []).join(" ")}`);
    };
    if (academic && goal.level === "beginner" && topics.some((t) => !arxivOk(t.name))) trace.skipped.push("arxiv:beginner");
    const tried = new Map(topics.map((t) => [t.name, new Set(t.phrases.map((p) => p.toLowerCase()))]));
    const pending = new Map<string, Candidate>();
    const seen = new Set<string>();
    let active: ResearchPlan["topics"] = topics.filter((t) => cov[t.name] < config.TARGET_PER_TOPIC);

    while (active.length) {
      trace.rounds++;
      // ACT: every phrase of every under-covered topic → every enabled connector; one failure never fails the run.
      const tasks: { label: string; q: string; ttlDays: number; run: () => Promise<RawItem[]> }[] = fanOut(
        active, enabled, REL.FETCH_PER_CONNECTOR,
      )
        .filter((pq) => pq.source !== "arxiv" || arxivOk(pq.topic))
        .map((pq) => ({ label: pq.source, q: pq.q, ttlDays: 7, run: () => fetchers[pq.source]!(pq.q) }));
      // Round 1 extras per topic: "new this month" (HN; arXiv by date when academic) and trusted explainer videos.
      if (trace.rounds === 1) {
        for (const t of active) {
          const q0 = t.phrases[0];
          if (fetchers.hn) tasks.push({ label: "hn:fresh", q: q0, ttlDays: 1, run: () => fetchers.hn!(q0, { fresh: true }) });
          if (academic && fetchers.arxiv && arxivOk(t.name)) tasks.push({ label: "arxiv:fresh", q: q0, ttlDays: 1, run: () => fetchers.arxiv!(q0, { fresh: true }) });
          if (config.YOUTUBE_API_KEY) {
            const topicTerms = terms(topicText(t));
            tasks.push({
              label: "youtube:explainer", q: q0, ttlDays: 7,
              run: () => fetchYoutubeExplainers(q0, (it) => lexicalMatch(topicTerms, `${it.title} ${it.text}`)),
            });
          }
        }
      }
      await report("fetching", `Searching ${enabled.join(", ")} for ${active.length} topic(s)`, 0, tasks.length);
      let fetchedQueries = 0;
      // Promise.all keeps task order, so results (and first-seen URL wins below) never depend on completion order.
      const results = await Promise.all(
        tasks.map(async (t) => {
          let items: RawItem[] = [];
          try {
            items = await cached(t.label, t.q, t.run, t.ttlDays);
            trace.fetched[t.label] = (trace.fetched[t.label] ?? 0) + items.length;
          } catch (e) {
            console.warn(`[research] ${t.label} "${t.q}" failed:`, e);
          }
          await report("fetching", `Searched "${t.q}" on ${t.label}`, ++fetchedQueries, tasks.length);
          return items;
        }),
      );
      const fresh = new Map<string, RawItem>();
      for (const it of results.flat()) {
        let url: string;
        try {
          url = canonicalUrl(it.url);
        } catch {
          continue;
        }
        // Every connector's text goes through the same cleaner before embedding/enrichment/fallback (site chrome out).
        if (isBlockedUrl(url)) continue; // Q&A farms, app stores, social networks never become cards
        if (!seen.has(url)) fresh.set(url, { ...it, text: cleanSourceText(it.text) || it.title });
        seen.add(url);
      }

      // Already in the corpus ⇒ link if relevant (no LLM).
      const existing = await q<{ id: string; canonical_url: string; emb: string | null }>(
        `SELECT id, canonical_url, embedding::text AS emb FROM content_items WHERE canonical_url = ANY($1)`,
        [[...fresh.keys()]],
      );
      const existingLinks: { id: string; topic: string; sim: number }[] = [];
      for (const r of existing) {
        const it = fresh.get(r.canonical_url)!;
        fresh.delete(r.canonical_url);
        const best = r.emb ? verifiedTopic(JSON.parse(r.emb), `${it.title} ${it.text}`) : null;
        if (best) existingLinks.push({ id: r.id, ...best });
      }
      linked += await link(existingLinks);

      // New ⇒ embed, assign best topic, keep relevant, per-topic cap + MMR to drop near-duplicates.
      const news = [...fresh.entries()];
      const vecs = news.length ? await embed(news.map(([, it]) => `${it.title} ${it.text}`)) : [];
      const byTopic = new Map<string, Candidate[]>();
      news.forEach(([url, it], i) => {
        const best = verifiedTopic(vecs[i], `${it.title} ${it.text}`);
        if (best) byTopic.set(best.topic, [...(byTopic.get(best.topic) ?? []), { url, it, vec: vecs[i], ...best }]);
      });
      const mmrOpts = {
        score: (c: Candidate) => c.sim + sourceBoost(goal.level, c.it), vec: (c: Candidate) => c.vec, lambda: REL.MMR_RESEARCH, dup: REL.DUP,
      };
      for (const [topic, cands] of byTopic) {
        // ponytail: MMR only within this round's candidates; cross-round near-dups are rare (round 2 = thin topics only).
        const already = [...pending.values()].filter((p) => p.topic === topic);
        const sorted = cands.sort(bySim);
        const kept = mmr(sorted, REL.PER_TOPIC_CAP - already.length, mmrOpts);
        // Reserve: up to FRESH_PER_TOPIC recent items beyond the cap, so "new this month" feeds have content.
        const recentKept = [...already, ...kept].filter(isRecent).length;
        const fresh = mmr(sorted.filter((c) => isRecent(c) && !kept.includes(c)), REL.FRESH_PER_TOPIC - recentKept, mmrOpts);
        for (const c of [...kept, ...fresh]) pending.set(c.url, c);
      }

      cov = await coverage();
      for (const p of pending.values()) cov[p.topic]++;

      // REFLECT: thin topics get one LLM call for alternative phrases, then another ACT round.
      const thin = topics.filter((t) => cov[t.name] < config.MIN_PER_TOPIC);
      if (!thin.length || trace.rounds >= config.MAX_ROUNDS) break;
      if (!budgetLeft()) {
        trace.budgetExhausted = true;
        break;
      }
      await report("reflecting", `Looking for better searches for ${thin.map((t) => t.name).join(", ")}`);
      let reflected: z.infer<typeof PlanSchema>;
      try {
        reflected = await llm(
          PlanSchema,
          { task: "reflect" },
          `Goal: ${goal.title} (${goal.level})\nThese topics found too few relevant sources. For EACH topic give 2 NEW short ` +
            `keyword search phrases (2-5 words): broader terms, synonyms or the standard name of the concept, different from the ` +
            `failed ones. Keep the topic names exactly.\n` +
            thin.map((t) => `Topic: ${t.name} | failed: ${[...tried.get(t.name)!].join("; ")}`).join("\n"),
        );
      } catch (e) {
        console.warn("[research] reflect failed:", e);
        break;
      }
      active = [];
      thin.forEach((t, i) => {
        const out = reflected.topics.find((x) => x.name.trim().toLowerCase() === t.name.toLowerCase()) ?? reflected.topics[i];
        const done = tried.get(t.name)!;
        const phrases = [...new Set((out?.phrases ?? []).map((p) => p.trim()).filter((p) => p && !done.has(p.toLowerCase())))].slice(0, 2);
        if (!phrases.length) return;
        phrases.forEach((p) => done.add(p.toLowerCase()));
        t.phrases = [...t.phrases, ...phrases].slice(0, 4);
        trace.reflected.push(t.name);
        active.push({ name: t.name, phrases });
      });
    }

    // FULL TEXT (crawl4ai, else a plain robots-respecting fetch): web items arrive with ~1-line snippets; give the LLM
    // the page's real text. Plus the best link-only library items per topic: a page that reads becomes a teaching card.
    // ponytail: capped at 12 + UPGRADE_PER_TOPIC per topic pages, 3 at a time.
    const thinText = [...pending.values()].filter((c) => (c.it.type === "article" || c.it.type === "news") && c.it.text.length < 400).slice(0, 12);
    const bare = await q<{ id: string; url: string; title: string; type: RawItem["type"]; source: string; curated: boolean; emb: string; topic: string; sim: number }>(
      `SELECT ci.id, ci.canonical_url AS url, ci.title, ci.type, ci.source, ci.curated, ci.embedding::text AS emb, gi.topic, gi.relevance AS sim
         FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
        WHERE gi.goal_id = $1 AND gi.topic IS NOT NULL AND ci.type NOT IN ('lesson', 'video', 'practice') AND ci.embedding IS NOT NULL
          AND NOT ${teachesSql("ci")}
        ORDER BY gi.relevance DESC, ci.canonical_url`,
      [goal.id],
    );
    const upgrades = topics.flatMap((t) => bare.filter((b) => b.topic === t.name && !isBlockedUrl(b.url) && !pending.has(b.url)).slice(0, UPGRADE_PER_TOPIC));
    const toRead = [...thinText.map((c) => ({ c })), ...upgrades.map((b) => ({ b }))];
    for (let i = 0; i < toRead.length; i += 3) {
      await report("reading", `Reading full text ${i + 1}/${toRead.length}`, i, toRead.length);
      await Promise.all(toRead.slice(i, i + 3).map(async (x) => {
        if ("c" in x) {
          const full = await readPage(x.c.it.url);
          if (full) x.c.it = { ...x.c.it, text: full.slice(0, 1500) };
          return;
        }
        const full = await readPage(x.b.url);
        if (!full || full.length < 400) return; // stays a link-only "Further reading" card
        const it: RawItem = { type: x.b.type, url: x.b.url, title: x.b.title, text: full.slice(0, 1500), source: x.b.source, curated: x.b.curated };
        pending.set(x.b.url, { url: x.b.url, it, vec: JSON.parse(x.b.emb), topic: x.b.topic, sim: x.b.sim, existingId: x.b.id });
        trace.upgraded = (trace.upgraded ?? 0) + 1;
      }));
    }

    // The topic's best readable non-Wikipedia page (docs, tutorial) grounds its lesson next to Wikipedia.
    await writeLessons((t) => {
      const c = [...pending.values()].filter((p) => p.topic === t.name && p.it.source !== "wikipedia" && p.it.text.length >= 400).sort(bySim)[0];
      return c ? { title: cleanTitle(c.it.title) || c.it.title, url: c.url, text: c.it.text } : null;
    });

    // ENRICH within budget; items the LLM skips (or that budget can't cover) keep an extractive summary.
    const batchSize = config.ENRICH_BATCH ?? ((await currentAi()).provider === "ollama" ? 8 : 20);
    const todo = [...pending.values()].sort(bySim);
    // SAVE per batch: items, goal links and quizzes become visible (and "ready" can flip) while research continues.
    // The card gate drops leftover site chrome; an item with no learning content left is not stored.
    const save = async (allRows: Row[]): Promise<number> => {
      const ups = allRows.filter((r) => r.c.existingId);
      if (ups.length) {
        // Library items read in full: enriched in place (shared rows; their list path in ci.topic stays).
        const g = ups.flatMap((r) => { const x = gateCard(r, cleanTitle(r.c.it.title)); return x ? [x] : []; });
        await q(
          `UPDATE content_items ci SET summary = u.summary, about = coalesce(u.about, ci.about), learn = coalesce(u.learn, ci.learn),
                  key_points = ARRAY(SELECT jsonb_array_elements_text(u.kp::jsonb)),
                  flow = CASE WHEN u.fl IS NULL THEN ci.flow ELSE ARRAY(SELECT jsonb_array_elements_text(u.fl::jsonb)) END,
                  role = coalesce(u.role, ci.role)
             FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) AS u(id, summary, about, learn, kp, fl, role)
            WHERE ci.id = u.id`,
          [g.map((r) => r.c.existingId), g.map((r) => r.summary), g.map((r) => r.about), g.map((r) => r.learn),
           g.map((r) => JSON.stringify(r.keyPoints)), g.map((r) => (r.flow ? JSON.stringify(r.flow) : null)), g.map((r) => r.role)],
        );
        const qz = g.filter((r) => r.quiz);
        if (qz.length) {
          await q(
            `INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation)
             SELECT u.id, u.question, ARRAY(SELECT jsonb_array_elements_text(u.choices::jsonb)), u.ai, u.expl
               FROM unnest($1::uuid[], $2::text[], $3::text[], $4::int[], $5::text[]) AS u(id, question, choices, ai, expl)
              WHERE NOT EXISTS (SELECT 1 FROM quiz_questions x WHERE x.item_id = u.id)`,
            [qz.map((r) => r.c.existingId), qz.map((r) => r.quiz!.question), qz.map((r) => JSON.stringify(r.quiz!.choices)),
             qz.map((r) => r.quiz!.answerIndex), qz.map((r) => r.quiz!.explanation ?? "")],
          );
        }
      }
      const batchRows = allRows.filter((r) => !r.c.existingId);
      const rows = batchRows.flatMap((r) => {
        const title = cleanTitle(r.c.it.title);
        const g = title ? gateCard(r, title) : null; // fragment titles ("· 2.") or nothing but chrome: not stored
        if (!g) trace.junkDropped++;
        return g ? [{ ...g, c: { ...g.c, it: { ...g.c.it, title } } }] : [];
      });
      const inserted = rows.length
        ? await q<{ id: string; canonical_url: string }>(
            `INSERT INTO content_items (type, canonical_url, external_id, title, summary, source, topic, difficulty, quality,
                                        curated, license, attribution, published_at, embedding, about, learn, key_points, flow, role)
             SELECT u.type, u.url, u.ext, u.title, u.summary, u.source, u.topic, u.difficulty, u.quality,
                    u.curated, u.license, u.attribution, u.pub, u.emb::vector, u.about, u.learn,
                    ARRAY(SELECT jsonb_array_elements_text(u.kp::jsonb)),
                    CASE WHEN u.fl IS NULL THEN NULL ELSE ARRAY(SELECT jsonb_array_elements_text(u.fl::jsonb)) END, u.role
               FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::real[],
                           $10::bool[], $11::text[], $12::text[], $13::timestamptz[], $14::text[], $15::text[], $16::text[], $17::text[],
                           $18::text[], $19::text[])
                    AS u(type, url, ext, title, summary, source, topic, difficulty, quality, curated, license, attribution, pub, emb,
                         about, learn, kp, fl, role)
             ON CONFLICT (canonical_url) DO NOTHING RETURNING id, canonical_url`,
            [
              rows.map((r) => r.c.it.type),
              rows.map((r) => r.c.url),
              rows.map((r) => r.c.it.externalId ?? null),
              rows.map((r) => stripEmoji(r.c.it.title)),
              rows.map((r) => r.summary),
              rows.map((r) => r.c.it.source),
              rows.map((r) => r.topic),
              rows.map((r) => r.difficulty),
              rows.map((r) => r.quality),
              rows.map((r) => r.c.it.curated ?? false),
              rows.map((r) => r.c.it.license ?? null),
              rows.map((r) => r.c.it.attribution ?? null),
              rows.map((r) => (r.c.it.publishedAt && !Number.isNaN(Date.parse(r.c.it.publishedAt)) ? r.c.it.publishedAt : null)),
              rows.map((r) => toVec(r.c.vec)),
              rows.map((r) => r.about),
              rows.map((r) => r.learn),
              rows.map((r) => JSON.stringify(r.keyPoints)),
              rows.map((r) => (r.flow ? JSON.stringify(r.flow) : null)),
              rows.map((r) => r.role),
            ],
          )
        : [];
      const rowByUrl = new Map(rows.map((r) => [r.c.url, r]));
      await link(inserted.map((x) => ({ id: x.id, topic: rowByUrl.get(x.canonical_url)!.c.topic, sim: rowByUrl.get(x.canonical_url)!.c.sim })));
      const quizzes = inserted.flatMap((x) => {
        const quiz = rowByUrl.get(x.canonical_url)!.quiz;
        return quiz ? [{ id: x.id, ...quiz }] : [];
      });
      if (quizzes.length) {
        await q(
          `INSERT INTO quiz_questions (item_id, question, choices, answer_index, explanation)
           SELECT u.id, u.question, ARRAY(SELECT jsonb_array_elements_text(u.choices::jsonb)), u.ai, u.expl
             FROM unnest($1::uuid[], $2::text[], $3::text[], $4::int[], $5::text[]) AS u(id, question, choices, ai, expl)`,
          [
            quizzes.map((x) => x.id),
            quizzes.map((x) => x.question),
            quizzes.map((x) => JSON.stringify(x.choices)),
            quizzes.map((x) => x.answerIndex),
            quizzes.map((x) => x.explanation ?? ""),
          ],
        );
      }
      return inserted.length;
    };
    let added = 0;
    await report("summarizing", `Summarizing ${todo.length} items`, 0, todo.length);
    for (let s = 0; s < todo.length; s += batchSize) {
      const batch = todo.slice(s, s + batchSize);
      const rows: Row[] = [];
      let enriched: z.infer<typeof EnrichSchema>["items"] = [];
      // Enrichment stops short of the budget so animations always get their calls (scenes, + Manim + 2 fixes when the
      // animator is configured); the reserve never takes the first 4 calls (plan, reflect, 2 batches) from research.
      const reserve = Math.min(
        Math.min(config.MAX_ANIMATIONS, topics.length) + (config.ANIMATOR_URL ? 3 : 0) + (hiring ? 2 : 0),
        Math.max(0, config.MAX_LLM_CALLS - 4),
      );
      if (usage.calls >= config.MAX_LLM_CALLS - reserve) trace.budgetExhausted = true;
      else {
        try {
          enriched = (
            await llm(EnrichSchema, { task: "enrich", n: batch.length }, enrichPrompt(goal, topics, batch.map((c) => c.it)))
          ).items;
        } catch (e) {
          console.warn("[research] enrich batch failed, using extractive fallback:", e);
        }
      }
      const byIndex = new Map(enriched.map((e) => [e.index, e]));
      batch.forEach((c, i) => {
        const e = byIndex.get(i);
        const fallbackSummary = extractiveSummary(c.it.text || c.it.title);
        // Misaligned enrichment (summary about a different item) is discarded wholesale, quiz included.
        if (!e || (e.summary?.trim() && !groundedSummary(e.summary, `${c.it.title} ${c.it.text}`))) {
          if (c.existingId) return; // a library item without enrichment stays as it was
          trace.fallback++;
          rows.push({
            c, summary: fallbackSummary, topic: c.topic, difficulty: goal.level, quality: c.sim, quiz: null, flow: null, role: null,
            ...fallbackCard(c.it.text || c.it.title),
          });
          return;
        }
        const quality = e.quality === undefined ? c.sim : normalizeQuality(e.quality);
        if (quality < 0.5) return; // the LLM judged it off-goal
        trace.enriched++;
        const summary = e.summary?.trim() || fallbackSummary;
        rows.push({
          c,
          summary,
          topic: topics.find((t) => t.name.toLowerCase() === e.topic?.trim().toLowerCase())?.name ?? c.topic,
          difficulty: normalizeLevel(e.difficulty, goal.level),
          quality,
          quiz: nameTheSource(groundedQuiz(e.quiz, `${c.it.title} ${c.it.text} ${summary}`), cleanTitle(c.it.title) || c.it.title),
          about: oneLine(e.about),
          learn: oneLine(e.learn),
          keyPoints: groundedPoints(e.keyPoints, `${c.it.title} ${c.it.text}`),
          flow: groundedFlow(e.flow, `${c.it.title} ${c.it.text}`),
          role: normalizeRole(e.role),
        });
      });
      added += await save(rows);
      await maybePregen(false);
      await report("summarizing", `Summarized ${Math.min(s + batchSize, todo.length)}/${todo.length} items`, Math.min(s + batchSize, todo.length), todo.length);
    }
    await report("saving", `Saved ${added} items`);

    // INTERVIEW: private likely-questions per blueprint round for job and interview goals (1-2 calls, before animations).
    if (hiring) {
      await report("summarizing", "Writing likely interview questions");
      try {
        // Usually a no-op: the interview-questions job queued at goal creation wrote them already (it holds the same lock).
        trace.questions = await withQuestionLock(goal.id, () => createInterviewQuestions({ goal, blueprint, userId: goal.user_id, topics, callsLeft: () => config.MAX_LLM_CALLS - usage.calls, llm }));
      } catch (e) {
        console.warn("[research] interview questions failed:", e);
      }
    }

    // ANIMATE: one Scene per topic (best objective first), grounded in the topic's stored key points; within budget.
    await createTopicAnimations({
      goal, topics, runId, llm, llmText: llmTextCounted, callsLeft: () => config.MAX_LLM_CALLS - usage.calls, trace, report,
    });

    // Curated library items are bare titles: with budget left, give up to ENRICH_BATCH per topic an about/learn line.
    if (budgetLeft()) {
      const bare = await q<{ id: string; title: string; section: string | null; topic: string }>(
        `SELECT ci.id, ci.title, ci.topic AS section, gi.topic FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
          WHERE gi.goal_id = $1 AND ci.curated AND ci.learn IS NULL AND gi.topic IS NOT NULL
          ORDER BY gi.relevance DESC, ci.canonical_url`,
        [goal.id],
      );
      for (const t of topics) {
        const batch = bare.filter((b) => b.topic === t.name).slice(0, batchSize);
        if (!batch.length) continue;
        if (!budgetLeft()) {
          trace.budgetExhausted = true;
          break;
        }
        await report("summarizing", `Describing ${batch.length} curated resources for ${t.name}`);
        let out: z.infer<typeof CuratedSchema>["items"] = [];
        try {
          out = (
            await llm(
              CuratedSchema,
              { task: "curated", n: batch.length },
              `Goal: ${goal.title} (${goal.level})\nThese are curated resources known only by title and ` +
                `list section. For EVERY item give: index, about (one line: what the resource is), learn (one line starting ` +
                `with a verb: what the learner gets from it). Use only what the title and section say; omit a field if unsure.\n\n` +
                batch.map((b, i) => `#${i} ${b.title}\n${b.section ?? ""}`).join("\n\n"),
            )
          ).items;
        } catch (e) {
          console.warn("[research] curated enrich failed:", e);
        }
        const done = out
          .map((o) => ({ b: batch[o.index], about: oneLine(o.about), learn: oneLine(o.learn) }))
          .filter((x) => x.b && x.learn);
        if (!done.length) continue;
        await q(
          `UPDATE content_items ci SET about = coalesce(u.about, ci.about), learn = u.learn
             FROM unnest($1::uuid[], $2::text[], $3::text[]) AS u(id, about, learn) WHERE ci.id = u.id`,
          [done.map((x) => x.b.id), done.map((x) => x.about), done.map((x) => x.learn)],
        );
        trace.curatedEnriched += done.length;
      }
    }

    await saveTopics();
    trace.coverageAfter = await coverage();
    await maybePregen(true);
    trace.llmCalls = usage.calls;
    await report("done", `Added ${added} items, linked ${linked}`);
    await q(
      `UPDATE research_runs SET status = 'succeeded', mode = 'full', items_added = $2, items_linked = $3, llm_calls = $4,
              input_tokens = $5, output_tokens = $6, trace = $7, finished_at = now() WHERE id = $1`,
      [runId, added, linked, usage.calls, usage.inputTokens, usage.outputTokens, JSON.stringify(trace)],
    );
  } catch (e) {
    trace.llmCalls = usage.calls;
    // Learners see a plain sentence; the technical cause stays in error_detail and the log.
    const detail = e instanceof Error ? e.message : String(e);
    console.error(`[research] run ${runId} failed:`, e);
    await report("failed", RUN_FAILED).catch(() => {});
    await q(
      `UPDATE research_runs SET status = 'failed', error = $2, error_detail = $7, llm_calls = $3, input_tokens = $4, output_tokens = $5,
              trace = $6, finished_at = now() WHERE id = $1`,
      [runId, RUN_FAILED, usage.calls, usage.inputTokens, usage.outputTokens, JSON.stringify(trace), detail.slice(0, 2000)],
    );
  }
}
