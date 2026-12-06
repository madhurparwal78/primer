import { z } from "zod";
import { config } from "@/lib/config";
import { q, toVec } from "@/lib/db";
import { llmObject } from "@/lib/llm";
import { clip, terms, cleanSourceText, groundedFlow, isVisualTopic, stripEmoji, publisherLabel, jaccard } from "@/lib/rag";
import { rerankScores } from "@/lib/rerank";
import { parseScene, sanitizeMermaid } from "@/lib/scene";
import { DEEPDIVE_FAILED, gradeSlides, groundMarkdown, slidesFromArticle } from "@/lib/deepdive";
import { SceneOutSchema, groundedScene, sceneBrief, scenePrompt } from "@/lib/animate";
import { getBoss } from "@/lib/research/enqueue";
import { fetchPageText } from "@/lib/connectors/crawl";
import { fetchWikipediaText } from "@/lib/connectors/wikipedia";
import { fetchArxivById } from "@/lib/connectors/arxiv";
import type { DeepDive, Scene } from "@/lib/types";

// Compact on purpose (small local models): flat fields, short slide objects, nullable extras.
export const DeepDiveOutSchema = z.object({
  title: z.string(),
  subtitle: z.string().nullish(),
  markdown: z.string(),
  mermaid: z.string().nullish(),
  flow: z.array(z.string()).nullish(),
  slides: z.array(z.object({ title: z.string(), points: z.array(z.string()), visual: z.string().nullish(), focus: z.number().nullish() })).nullish(),
});

const SYSTEM =
  "You are an expert teacher writing a clear, engaging article for a learner. Respond only with JSON matching the schema. " +
  "Use ONLY the provided sources; never invent facts. Be concrete and plain-spoken. No emoji.";

type ItemRow = {
  id: string; title: string; summary: string; key_points: string[]; flow: string[] | null; url: string; source: string;
  type: string; external_id: string | null; emb: string | null; topic: string | null; level: string | null;
};

async function fullText(it: ItemRow): Promise<string | null> {
  try {
    if (it.source === "wikipedia") return cleanSourceText((await fetchWikipediaText(it.title)) ?? "") || null;
    if (it.source === "arxiv" && it.external_id) return cleanSourceText((await fetchArxivById(it.external_id))?.text ?? "") || null;
    if (it.type !== "video") return await fetchPageText(it.url, 6000);
  } catch (e) {
    console.warn(`[deepdive] full text for ${it.url} failed:`, e);
  }
  return null;
}

/** Subtitle must add something: if it repeats the title, use the article's first sentence instead. */
export function distinctSubtitle(subtitle: string, title: string, markdown: string): string {
  const s = clip(subtitle.trim(), 200);
  if (s && s.toLowerCase() !== title.trim().toLowerCase() && jaccard(s, title) <= 0.85) return s;
  const first = markdown.replace(/^#.*$/gm, "").replace(/\s*\[\d+\]/g, "").split(/(?<=[.!?])\s+/).map((x) => x.trim()).find((x) => x.split(" ").length >= 5);
  return first ? clip(first, 140) : "";
}

/** LaTeX or formula-looking text: worth a Manim render. */
const hasMath = (md: string) => /\$[^$\n]+\$|\\(frac|sum|int|sqrt|cdot)\b|\b[a-z]\s*[=^]\s*[\d(a-z]/i.test(md);

/**
 * Worker job 'deepdive': context (full text + top-4 related via pgvector, reranked) → ONE LLM call → grounded article
 * with slides and flow. Then a scene (the topic's, or one extra call), and with the animator configured an article
 * Manim render when there is a process or math.
 */
export async function runDeepDive(itemId: string): Promise<void> {
  const [claimed] = await q(`UPDATE deepdives SET status = 'running', updated_at = now() WHERE item_id = $1 AND status = 'queued' RETURNING 1`, [itemId]);
  if (!claimed) return;
  try {
    const [it] = await q<ItemRow>(
      `SELECT ci.id, ci.title, ci.summary, ci.key_points, ci.flow, ci.canonical_url AS url, ci.source, ci.type, ci.external_id,
              ci.embedding::text AS emb, ci.topic,
              (SELECT g.level FROM goal_items gi JOIN goals g ON g.id = gi.goal_id WHERE gi.item_id = ci.id LIMIT 1) AS level
         FROM content_items ci WHERE ci.id = $1`,
      [itemId],
    );
    if (!it) throw new Error("item not found");
    const stored = [it.summary, ...it.key_points, ...(it.flow ?? [])].filter(Boolean).join("\n");
    const main = [clip((await fullText(it)) ?? "", 6000), stored].filter(Boolean).join("\n");

    type Rel = { title: string; summary: string; key_points: string[]; url: string; source: string; sim: number };
    let related: Rel[] = [];
    let videos: DeepDive["videos"] = [];
    if (it.emb) {
      const vec = toVec(JSON.parse(it.emb) as number[]);
      related = await q<Rel>(
        `SELECT title, summary, key_points, canonical_url AS url, source, 1 - (embedding <=> $1::vector) AS sim FROM content_items
          WHERE id <> $2 AND embedding IS NOT NULL AND type <> 'video' AND summary <> ''
          ORDER BY embedding <=> $1::vector, canonical_url LIMIT 20`,
        [vec, itemId],
      );
      related = related.filter((r) => r.sim >= 0.35);
      const scores = await rerankScores(`${it.title} ${it.summary}`, related.map((r) => `${r.title}. ${r.summary}`));
      if (scores) related = related.map((r, i) => ({ r, s: scores[i] })).sort((a, b) => b.s - a.s).map((x) => x.r);
      related = related.slice(0, 4);
      videos = (await q<{ external_id: string; title: string; sim: number }>(
        `SELECT external_id, title, 1 - (embedding <=> $1::vector) AS sim FROM content_items
          WHERE type = 'video' AND external_id IS NOT NULL AND source LIKE 'youtube%' AND id <> $2 AND embedding IS NOT NULL
          ORDER BY embedding <=> $1::vector, canonical_url LIMIT 2`,
        [vec, itemId],
      )).filter((v) => v.sim >= 0.4).map((v) => ({ youtubeId: v.external_id, title: stripEmoji(v.title) }));
    }

    const sources: DeepDive["sources"] = [
      { n: 1, title: stripEmoji(it.title), url: it.url, source: publisherLabel(it.url, it.source) },
      ...related.map((r, i) => ({ n: i + 2, title: stripEmoji(r.title), url: r.url, source: publisherLabel(r.url, r.source) })),
    ];
    const texts = [main, ...related.map((r) => [r.summary, ...r.key_points].join("\n"))];
    const context = sources.map((s, i) => `[${s.n}] ${s.title} (${s.source})\n${clip(texts[i], i === 0 ? 6000 : 1200)}`).join("\n\n");
    const out = (await llmObject(
      DeepDiveOutSchema,
      SYSTEM,
      `[[DEEPDIVE]]\nTopic: ${it.title}\n\nSources (cite as [n], use only these):\n${context}\n\n` +
        `Write a Medium-style "go deeper" article in markdown (500-900 words) with these sections as ## headings: Why it matters, ` +
        `The core idea, How it works, Worked example, Common misconceptions, Key takeaways. Cite sources inline as [n]: cite ` +
        `every source you draw on (use several where relevant, not only [1]). No URLs. ` +
        `Also give: title; subtitle (one line); mermaid: a small "flowchart TD" (<=12 nodes, plain short labels without quotes, ` +
        `brackets or parentheses) or null; flow: 3-6 ordered short steps of the main process, or null; slides: 5-8 slides for a ` +
        `short talk, each {"title": <=60 chars, "points": 1-3 bullets <=110 chars, "visual": "flow" (then "focus": step index) ` +
        `or "none"}.`,
    )).output;

    const markdown = stripEmoji(groundMarkdown(out.markdown, `${it.title}\n${context}`, sources.length));
    if (terms(markdown).size < 20) throw new Error("article was not grounded in the sources");
    const flow = groundedFlow(out.flow, context) ?? (it.flow && it.flow.length >= 3 ? it.flow.map(stripEmoji) : null);

    // Scene: the topic's animation, else this item's earlier one, else ONE extra call (grounded in the item's facts).
    const [prior] = await q<{ scene: unknown }>(
      `SELECT a.scene FROM animations a
        WHERE a.item_id = $1 OR a.id = (SELECT a2.id FROM animations a2 JOIN goal_items gi ON gi.goal_id = a2.goal_id AND gi.topic = a2.topic
                                         WHERE gi.item_id = $1 AND a2.item_id IS NULL ORDER BY a2.created_at DESC LIMIT 1)
        ORDER BY (a.item_id IS NULL), a.created_at DESC LIMIT 1`,
      [itemId],
    );
    let scene: Scene | null = prior ? parseScene(prior.scene) : null;
    const facts = [it.title, ...(flow ?? []), ...it.key_points, ...it.summary.split(/(?<=[.!?])\s+/)].filter(Boolean).slice(0, 12);
    let madeScene = false;
    if (!scene) {
      try {
        const s = parseScene((await llmObject(SceneOutSchema, SYSTEM, scenePrompt(sceneBrief(it.title, `Explain ${it.title}`, facts)))).output);
        if (s && groundedScene(s, facts.join(" "))) {
          scene = s;
          madeScene = true;
        }
      } catch (e) {
        console.warn(`[deepdive] scene for ${it.title} failed:`, e);
      }
    }

    const fromArticle = slidesFromArticle(markdown, flow, stripEmoji(it.title));
    const graded = gradeSlides(out.slides, flow, !!scene, context);
    // Contract is 5-8 slides: 4 good LLM slides are topped up with section slides (titles not already used).
    const slides = graded
      ? [...graded, ...fromArticle.filter((f) => f.visual === "none" && !graded.some((g) => g.title.toLowerCase() === f.title.toLowerCase()))].slice(0, Math.max(5, graded.length))
      : fromArticle;
    const words = markdown.split(/\s+/).filter(Boolean).length;
    const article: DeepDive = {
      title: clip(out.title.trim() || it.title, 120),
      subtitle: distinctSubtitle(out.subtitle ?? "", out.title.trim() || it.title, markdown),
      readMinutes: Math.max(1, Math.round(words / 220)),
      markdown,
      mermaid: sanitizeMermaid(out.mermaid),
      scene,
      videos,
      sources,
      slides,
      flow,
      videoUrl: null, // resolved live by GET once the article's render is ready
    };
    await q(`UPDATE deepdives SET status = 'ready', article = $2, error = NULL, updated_at = now() WHERE item_id = $1`, [itemId, JSON.stringify(article)]);

    // Article video (optional sidecar): process or math → an item-level animation, rendered by the 'animate' job.
    if (config.ANIMATOR_URL && scene && (flow || hasMath(markdown) || isVisualTopic(it.title))) {
      const [existing] = await q(`SELECT 1 FROM animations WHERE item_id = $1 AND render_status IN ('queued', 'rendering', 'ready')`, [itemId]);
      if (!existing) {
        const request = `[[MANIM]]\nTopic: ${it.title}. Learner level: ${it.level ?? "beginner"}.\nGoal: Explain ${it.title}.\n` +
          `Key facts:\n${(flow ?? facts).slice(0, 8).map((f) => `- ${f}`).join("\n")}`;
        const [{ id }] = await q<{ id: string }>(
          `INSERT INTO animations (item_id, topic, title, scene, manim_request, render_status) VALUES ($1, $2, $3, $4, $5, 'queued') RETURNING id`,
          [itemId, it.topic ?? it.title, scene.title, JSON.stringify(scene), request],
        );
        await (await getBoss()).send("animate", { animationId: id }, { retryLimit: 0, expireInSeconds: 1800 });
      }
    } else if (madeScene) {
      await q(`INSERT INTO animations (item_id, topic, title, scene) VALUES ($1, $2, $3, $4)`, [itemId, it.topic ?? it.title, scene!.title, JSON.stringify(scene)]);
    }
  } catch (e) {
    console.error(`[deepdive] ${itemId} failed:`, e);
    await q(`UPDATE deepdives SET status = 'failed', error = $2, error_detail = $3, updated_at = now() WHERE item_id = $1`,
      [itemId, DEEPDIVE_FAILED, (e instanceof Error ? e.message : String(e)).slice(0, 2000)]);
  }
}
