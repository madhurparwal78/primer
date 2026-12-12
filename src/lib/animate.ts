import { readFileSync } from "node:fs";
import http from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ModelMessage } from "ai";
import { config } from "@/lib/config";
import { q } from "@/lib/db";
import { llmText, type LlmCall, type LlmTask } from "@/lib/llm";
import { aiUser } from "@/lib/ai-settings";
import { terms, lexicalMatch, isVisualTopic } from "@/lib/rag";
import { parseScene } from "@/lib/scene";
import { getBoss } from "@/lib/research/enqueue";
import { videoFile } from "@/lib/media";
import type { ResearchProgress, ResearchTrace, Scene, StoredTopic } from "@/lib/types";

// Loose shape for the LLM: every non-essential field nullish (small models emit null/omit fields); parseScene() then
// repairs element by element and applies the strict rules.
const num = z.number().nullish();
const str = z.string().nullish();
export const SceneOutSchema = z.object({
  title: z.string(),
  elements: z.array(z.object({
    id: z.string(), type: z.enum(["text", "box", "circle", "arrow", "math", "bar"]),
    text: str, label: str, tex: str, from: str, to: str, x: num, y: num, w: num, h: num, r: num, value: num,
    size: z.enum(["sm", "md", "lg"]).nullish(),
  })),
  steps: z.array(z.object({ caption: z.string(), show: z.array(z.string()), hide: z.array(z.string()).nullish(), highlight: z.array(z.string()).nullish() })),
});

// A concrete example: qwen3:4b followed the field list poorly (boxes without label, text without text) until shown one.
const SCENE_RULES =
  "Design a short animated explainer as a declarative scene on a 0..100 x 0..100 canvas (x right, y down). Use 4-10 " +
  "elements and 3-6 steps. Element shapes (every listed field is required): " +
  '{"id":"t1","type":"text","text":"Cause","x":20,"y":15} {"id":"b1","type":"box","label":"Input","x":20,"y":50} ' +
  '{"id":"c1","type":"circle","label":"Result","x":60,"y":50} {"id":"a1","type":"arrow","from":"b1","to":"c1","label":"leads to"} ' +
  '{"id":"m1","type":"math","tex":"a + b = c","x":50,"y":85} {"id":"v1","type":"bar","label":"Amount","value":70,"x":80,"y":60}. ' +
  "Replace these example words with the topic's own terms. " +
  "Each step: a caption (<=140 chars, plain words the learner reads while it plays, built from the facts) and show: ids " +
  "that appear (optionally hide/highlight). Use only ids you defined; arrows connect defined elements. Use ONLY the facts given.";

export const sceneBrief = (topic: string, objective: string, facts: string[]) =>
  `Topic: ${topic}\nObjective: ${objective}\nFacts:\n${facts.map((f) => `- ${f}`).join("\n")}`;
export const scenePrompt = (brief: string) => `${brief}\n\n${SCENE_RULES}`;

/** animator/PROMPT.md → system prompt, few-shot turns and retry template (the animator agent owns its wording). */
export function manimProtocol(md = readPrompt()): { system: string; fewShot: ModelMessage[]; retry: string } {
  const section = (title: RegExp) => md.split(/^## /m).find((s) => title.test(s.split("\n")[0])) ?? "";
  // Closing fence must sit on its own line: the system prompt itself mentions "```python" inline.
  const block = (s: string, lang: string) => s.match(new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```[ \\t]*(?:\\n|$)"))?.[1].trim();
  const system = block(section(/^System prompt/), "text") ?? FALLBACK_SYSTEM;
  const fewShot = md.split(/^## /m).filter((s) => /^Few-shot example/.test(s)).flatMap((s): ModelMessage[] => {
    const user = block(s, "text");
    const code = block(s, "python");
    return user && code ? [{ role: "user", content: user }, { role: "assistant", content: fence(code) }] : [];
  });
  const retry = block(section(/^Retry template/), "text") ?? "The previous code failed with:\n<stderr_tail>\nFix it and return the full corrected code only.";
  return { system, fewShot, retry };
}
const FALLBACK_SYSTEM =
  "You write Manim Community Edition code. Return ONLY one ```python code block: `from manim import *` (numpy, math allowed), " +
  "exactly one class Explainer(Scene) with construct(self). No files, network or shell. At most 15 seconds.";
function readPrompt(): string {
  try {
    return readFileSync(path.resolve("animator/PROMPT.md"), "utf8");
  } catch {
    return "";
  }
}
const fence = (code: string) => "```python\n" + code + "\n```";
const SCENE_CLASS = /class\s+(\w+)\s*\(\s*\w*Scene\s*\)/g;
/**
 * The last fenced block that defines a Scene (replies may quote broken snippets first), else the raw reply. Small models
 * rename the class ("CylinderExample"): a single Scene subclass is renamed to Explainer; anything else → null.
 */
export const extractManim = (text: string) => {
  const blocks = [...text.matchAll(/```(?:python|py)?[ \t]*\r?\n([\s\S]*?)```/gi)].map((m) => m[1].trim()).filter((c) => new RegExp(SCENE_CLASS.source).test(c));
  const c = blocks.at(-1) ?? text.trim();
  const classes = [...c.matchAll(SCENE_CLASS)].map((m) => m[1]);
  if (c.includes("```") || !/^\s*from manim import \*/m.test(c) || new Set(classes).size !== 1) return null;
  return classes[0] === "Explainer" ? c : c.replace(new RegExp(`\\b${classes[0]}\\b`, "g"), "Explainer");
};
/**
 * Deterministic pre-render fix for the most common small-model bug: 2D tuples as points (Manim points are 3D), e.g.
 * .move_to((0, 1)), Line(start=(0, 0), end=(1, 2)), Dot((1, 1)) → [x, y, 0]. Saves a render + LLM fix round trip.
 */
export const lintManim = (code: string) =>
  code.replace(
    /(\.move_to\(|\.shift\(|\.next_to\(|\bDot\(|\bstart\s*=\s*|\bend\s*=\s*|\bpoint\s*=\s*|\bLine\(|\bArrow\(|,\s*)\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)(?=\s*[,)])/g,
    "$1[$2, $3, 0]",
  );

/** Manim's Rich tracebacks are mostly box drawing: keep the text, drop frame borders, keep the tail (the exception). */
export const condenseTraceback = (s: string, max = 1500) =>
  s.split("\n").map((l) => l.replace(/[│╭╮╰╯─┃━┏┓┗┛]+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n").slice(-max);

/** At least half the captions must share a non-stopword term with the facts the scene was built from. */
export const groundedScene = (scene: Scene, facts: string) => {
  const src = terms(facts);
  return scene.steps.filter((s) => lexicalMatch(src, s.caption)).length * 2 >= scene.steps.length;
};

/**
 * Research step: (1) one Scene per topic (curriculum order, MAX_ANIMATIONS, budget permitting), then (2) with the
 * animator configured, Manim code for visual topics while keeping 2 calls of headroom for the render job's fixes.
 */
export async function createTopicAnimations(ctx: {
  goal: { id: string; title: string; level: string };
  topics: StoredTopic[];
  runId: string;
  llm: LlmCall;
  llmText: (task: LlmTask, system: string, messages: ModelMessage[]) => Promise<string>;
  callsLeft: () => number;
  trace: ResearchTrace;
  report: (stage: ResearchProgress["stage"], message: string) => Promise<void>;
}): Promise<void> {
  const { goal, topics, runId, llm, callsLeft, trace, report } = ctx;
  const done = new Set((await q<{ topic: string }>(`SELECT DISTINCT topic FROM animations WHERE goal_id = $1`, [goal.id])).map((r) => r.topic));
  const created: { id: string; t: StoredTopic; objective: string; facts: string[] }[] = [];
  for (const t of [...topics].sort((a, b) => a.order - b.order)) {
    if (trace.animations >= config.MAX_ANIMATIONS) break;
    if (done.has(t.name)) continue;
    const material = await q<{ title: string; summary: string; key_points: string[] }>(
      `SELECT ci.title, ci.summary, ci.key_points FROM goal_items gi JOIN content_items ci ON ci.id = gi.item_id
        WHERE gi.goal_id = $1 AND gi.topic = $2
        ORDER BY cardinality(ci.key_points) > 0 DESC, gi.relevance DESC, ci.canonical_url LIMIT 6`,
      [goal.id, t.name],
    );
    if (!material.length) continue;
    if (callsLeft() <= 0) {
      trace.budgetExhausted = true;
      break;
    }
    await report("summarizing", `Animating ${t.name}`);
    const objective = t.objectives?.[0] ?? `Explain ${t.name}`;
    const facts = material.flatMap((m) => [m.title, ...(m.key_points.length ? m.key_points : [m.summary])]).slice(0, 16);
    let scene: Scene | null = null;
    try {
      scene = parseScene(await llm(SceneOutSchema, { task: "scene" }, scenePrompt(sceneBrief(t.name, objective, facts))));
    } catch (e) {
      console.warn(`[research] scene for "${t.name}" failed:`, e);
    }
    if (!scene || !groundedScene(scene, facts.join(" "))) {
      console.warn(`[research] scene for "${t.name}" dropped: ${scene ? "not grounded in the topic's facts" : "invalid"}`);
      continue;
    }
    const [{ id }] = await q<{ id: string }>(
      `INSERT INTO animations (goal_id, run_id, topic, title, scene, ai_user) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [goal.id, runId, t.name, scene.title, JSON.stringify(scene), aiUser.getStore() ?? null],
    );
    trace.animations++;
    created.push({ id, t, objective, facts });
  }

  if (!videosEnabled()) return;
  const { system, fewShot } = manimProtocol();
  for (const a of created) {
    if (!isVisualTopic(`${goal.title} ${a.t.name} ${(a.t.objectives ?? []).join(" ")}`)) continue;
    if (callsLeft() <= 2) break; // leave room for up to 2 render fixes (charged to this run)
    await report("summarizing", `Writing a Manim animation for ${a.t.name}`);
    const request = `Topic: ${a.t.name}. Learner level: ${goal.level}.\nGoal: ${a.objective}.\nKey facts:\n${a.facts.slice(0, 8).map((f) => `- ${f}`).join("\n")}`;
    try {
      const raw = extractManim(await ctx.llmText({ task: "manim" }, system, [...fewShot, { role: "user", content: request }]));
      const code = raw && lintManim(raw);
      if (!code) continue;
      await q(`UPDATE animations SET manim_code = $2, manim_request = $3, render_status = 'queued', queued_at = now() WHERE id = $1`, [a.id, code, request]);
      await sendRender(a.id);
      trace.manimQueued++;
    } catch (e) {
      console.warn(`[research] manim for "${a.t.name}" failed:`, e);
    }
  }
}

/**
 * Spend one LLM call from the originating run's budget (atomic); false when exhausted. Article animations (no run) are
 * bounded by the job's own limits instead (1 code call + at most 2 fixes, per on-demand/pregen deep dive).
 */
async function reserveLlmCall(runId: string | null, article: boolean): Promise<boolean> {
  if (!runId) return article;
  const r = await q(`UPDATE research_runs SET llm_calls = llm_calls + 1 WHERE id = $1 AND llm_calls < $2 RETURNING 1`, [runId, config.MAX_LLM_CALLS]);
  return r.length > 0;
}

const RENDER_TIMEOUT_MS = 240_000; // sidecar renders take up to ~200s on a laptop CPU
const JOB = { retryLimit: 0, expireInSeconds: 1800 };
const lastLine = (s: string) => s.trim().split("\n").filter(Boolean).at(-1) ?? "";
/**
 * POST to the sidecar over node:http, one connection per request. Node's fetch (undici) crashed the whole worker with an
 * internal assertion (Parser.finish) when the sidecar's Python server closed the socket; here socket errors just reject.
 * An object so tests can stub it.
 */
export const sidecar = {
  post: (url: string, body: string, timeoutMs: number): Promise<Response> => new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: "POST", agent: false, timeout: timeoutMs,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c)).on("error", reject)
        .on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502 })));
    });
    req.on("timeout", () => req.destroy(new Error(`render timed out after ${timeoutMs / 1000}s`))).on("error", reject);
    req.end(body);
  }),
};

/** Video work is wanted: a sidecar is reachable here, or (WORKER_ROLE=llm) a render-only worker elsewhere renders it. */
export const videosEnabled = () => !!config.ANIMATOR_URL || config.WORKER_ROLE === "llm";
export const sendRender = async (animationId: string) => (await getBoss()).send("render", { animationId }, JOB);
export const sendWrite = async (animationId: string) => (await getBoss()).send("animate", { animationId }, JOB);

/**
 * Worker job 'animate' (LLM side, never renders): write the Manim code for a row queued with only its request, or —
 * when the render job handed it back (needs_fix) — send render_error back as PROMPT.md's retry turn (charged to the
 * run's budget). Then queue 'render'.
 */
export async function writeAnimation(animationId: string): Promise<void> {
  const [row] = await q<{ manim_code: string | null; manim_request: string | null; run_id: string | null; item_id: string | null; topic: string; needs_fix: boolean; render_error: string | null }>(
    `UPDATE animations SET render_status = 'writing', claimed_at = now(), started_at = coalesce(started_at, now())
      WHERE id = $1 AND render_status = 'queued' AND (manim_code IS NULL OR needs_fix)
     RETURNING manim_code, manim_request, run_id, item_id, topic, needs_fix, render_error`,
    [animationId],
  );
  if (!row) return;
  const fail = (error: string) =>
    q(`UPDATE animations SET render_status = 'failed', needs_fix = false, render_error = $2 WHERE id = $1`, [animationId, error.slice(-2000)]);
  if (!videosEnabled() || (!row.manim_code && !row.manim_request)) return void (await fail("animator not configured"));
  const { system, fewShot, retry } = manimProtocol();
  // Requests stored before tasks replaced prompt markers start with a "[[MANIM]]" line: never send it to a model.
  const request = row.manim_request?.replace(/^\[\[MANIM\]\]\n/, "") ?? `Topic: ${row.topic}.`;
  let code: string | null;
  try {
    if (row.needs_fix && row.manim_code) {
      if (!(await reserveLlmCall(row.run_id, !!row.item_id))) return void (await fail(`${row.render_error ?? ""}\n(LLM budget exhausted; stopped)`));
      const convo: ModelMessage[] = [...fewShot, { role: "user", content: request }, { role: "assistant", content: fence(row.manim_code) },
        { role: "user", content: retry.replace("<stderr_tail>", row.render_error ?? "") }];
      const next = extractManim((await llmText({ task: "manim" }, system, convo)).text);
      if (!next) return void (await fail(`${row.render_error ?? ""}\n(retry returned no Explainer scene)`));
      code = lintManim(next);
    } else {
      const raw = extractManim((await llmText({ task: "manim" }, system, [...fewShot, { role: "user", content: request }])).text);
      code = raw && lintManim(raw);
      if (!code) return void (await fail("code generation returned no Explainer scene"));
    }
  } catch (e) {
    return void (await fail(e instanceof Error ? e.message : String(e)));
  }
  await q(`UPDATE animations SET manim_code = $2, needs_fix = false, render_status = 'queued', attempt = attempt + $3 WHERE id = $1`,
    [animationId, code, row.needs_fix ? 1 : 0]);
  await sendRender(animationId);
}

/**
 * Worker job 'render' (no LLM): POST the code to the sidecar, save the MP4. On 400 (validation, `error`) or 422 (Manim
 * failed, `stderr_tail`) the error goes back through the row (needs_fix) to the 'animate' job for a rewrite — at most 2
 * rewrites, stop early when the same error repeats. 503 (busy) waits and tries again.
 */
export async function renderAnimation(animationId: string, opts: { busyWaitMs?: number } = {}): Promise<void> {
  const [row] = await q<{ manim_code: string; render_error: string | null; attempt: number }>(
    `UPDATE animations SET render_status = 'rendering', claimed_at = now(), started_at = coalesce(started_at, now())
      WHERE id = $1 AND render_status = 'queued' AND manim_code IS NOT NULL AND NOT needs_fix
     RETURNING manim_code, render_error, attempt`,
    [animationId],
  );
  if (!row) return;
  const fail = (error: string) =>
    q(`UPDATE animations SET render_status = 'failed', render_error = $2 WHERE id = $1`, [animationId, error.slice(-2000)]); // tail = the exception
  if (!config.ANIMATOR_URL) return void (await fail("animator not configured"));
  try {
    for (let busy = 0; ; busy++) {
      const res = await sidecar.post(`${config.ANIMATOR_URL.replace(/\/$/, "")}/render`, JSON.stringify({ code: row.manim_code, quality: "l" }), RENDER_TIMEOUT_MS);
      if (res.ok) {
        const file = videoFile(animationId);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, Buffer.from(await res.arrayBuffer()));
        await q(`UPDATE animations SET render_status = 'ready', video_path = $2, render_error = NULL, finished_at = now() WHERE id = $1`,
          [animationId, `anim/${animationId}.mp4`]);
        return;
      }
      if (res.status === 503 && busy < 4) {
        await new Promise((r) => setTimeout(r, opts.busyWaitMs ?? 15_000));
        continue;
      }
      const err = (await res.json().catch(() => ({}))) as { error?: string; stderr_tail?: string };
      const message = condenseTraceback((res.status === 422 ? err.stderr_tail || err.error : err.error || err.stderr_tail) ?? `HTTP ${res.status}`);
      const repeated = !!row.render_error && lastLine(message) === lastLine(row.render_error);
      if ((res.status !== 400 && res.status !== 422) || row.attempt >= 2 || repeated) {
        return void (await fail(`${res.status}: ${message}${repeated ? "\n(same error repeated; stopped)" : ""}`));
      }
      await q(`UPDATE animations SET render_status = 'queued', needs_fix = true, render_error = $2 WHERE id = $1`, [animationId, message.slice(-2000)]);
      await sendWrite(animationId);
      return;
    }
  } catch (e) {
    await fail(e instanceof Error ? e.message : String(e));
  }
}

/**
 * Video rows orphaned by a dead worker (claimed > 15 min ago, or never claimed but marked busy) and the old reaper's
 * 'worker lost' failures go back to the queue: code present → 'render', else → 'animate'. `renderer`: called by the (single)
 * render worker at startup, when none of the 'rendering' rows can still be in flight.
 * ponytail: no cap on reaper requeues; add one if a render ever crashes its worker every time.
 */
export async function requeueStaleVideos(renderer = false): Promise<number> {
  const rows = await q<{ id: string; write: boolean }>(
    `UPDATE animations SET render_status = 'queued', claimed_at = NULL, queued_at = coalesce(queued_at, now()),
            render_error = CASE WHEN render_error = 'worker lost' THEN NULL ELSE render_error END
      WHERE (render_status IN ('writing', 'rendering') AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes'))
         OR (render_status = 'rendering' AND $1)
         OR (render_status = 'failed' AND render_error = 'worker lost')
     RETURNING id, (manim_code IS NULL OR needs_fix) AS write`,
    [renderer],
  );
  for (const r of rows) await (r.write ? sendWrite(r.id) : sendRender(r.id));
  return rows.length;
}
