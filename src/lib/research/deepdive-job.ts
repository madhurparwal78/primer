import { z } from "zod";
import { q, toVec } from "@/lib/db";
import { llmObject } from "@/lib/llm";
import { clip, terms, cleanSourceText } from "@/lib/rag";
import { rerankScores } from "@/lib/rerank";
import { parseScene, sanitizeMermaid } from "@/lib/scene";
import { groundMarkdown } from "@/lib/deepdive";
import { fetchPageText } from "@/lib/connectors/crawl";
import { fetchWikipediaText } from "@/lib/connectors/wikipedia";
import { fetchArxivById } from "@/lib/connectors/arxiv";
import type { DeepDive } from "@/lib/types";

export const DeepDiveOutSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  markdown: z.string(),
  mermaid: z.string().nullable().optional(),
});

type ItemRow = {
  id: string; title: string; summary: string; key_points: string[]; flow: string[] | null; url: string; source: string;
  type: string; external_id: string | null; emb: string | null; topic: string | null;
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

/** Worker job 'deepdive': context (full text + top-4 related via pgvector, reranked) → ONE LLM call → grounded article. */
export async function runDeepDive(itemId: string): Promise<void> {
  const [claimed] = await q(`UPDATE deepdives SET status = 'running', updated_at = now() WHERE item_id = $1 AND status = 'queued' RETURNING 1`, [itemId]);
  if (!claimed) return;
  try {
    const [it] = await q<ItemRow>(
      `SELECT id, title, summary, key_points, flow, canonical_url AS url, source, type, external_id, embedding::text AS emb, topic
         FROM content_items WHERE id = $1`,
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
      )).filter((v) => v.sim >= 0.4).map((v) => ({ youtubeId: v.external_id, title: v.title }));
    }

    const sources: DeepDive["sources"] = [
      { n: 1, title: it.title, url: it.url, source: it.source },
      ...related.map((r, i) => ({ n: i + 2, title: r.title, url: r.url, source: r.source })),
    ];
    const texts = [main, ...related.map((r) => [r.summary, ...r.key_points].join("\n"))];
    const context = sources.map((s, i) => `[${s.n}] ${s.title} (${s.source})\n${clip(texts[i], i === 0 ? 6000 : 1200)}`).join("\n\n");
    const out = (await llmObject(
      DeepDiveOutSchema,
      "You are an expert teacher writing a clear, engaging article for a learner. Respond only with JSON matching the schema. " +
        "Use ONLY the provided sources; never invent facts. Be concrete and plain-spoken.",
      `[[DEEPDIVE]]\nTopic: ${it.title}\n\nSources (cite as [n], use only these):\n${context}\n\n` +
        `Write a Medium-style "go deeper" article in markdown (500-900 words) with these sections as ## headings: Why it matters, ` +
        `The core idea, How it works, Worked example, Common misconceptions, Key takeaways. Cite sources inline as [n]. No URLs. ` +
        `Also give title, a one-line subtitle, and mermaid: a small "flowchart TD" (<=12 nodes, plain short labels without ` +
        `quotes, brackets or parentheses) if a process or structure is worth drawing, else null.`,
    )).output;

    const markdown = groundMarkdown(out.markdown, `${it.title}\n${context}`, sources.length);
    if (terms(markdown).size < 20) throw new Error("article was not grounded in the sources");
    const [anim] = await q<{ scene: unknown }>(
      `SELECT a.scene FROM animations a JOIN goal_items gi ON gi.goal_id = a.goal_id AND gi.topic = a.topic
        WHERE gi.item_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
      [itemId],
    );
    const words = markdown.split(/\s+/).filter(Boolean).length;
    const article: DeepDive = {
      title: clip(out.title.trim() || it.title, 120),
      subtitle: clip(out.subtitle?.trim() ?? "", 200),
      readMinutes: Math.max(1, Math.round(words / 220)),
      markdown,
      mermaid: sanitizeMermaid(out.mermaid),
      scene: anim ? parseScene(anim.scene) : null,
      videos,
      sources,
    };
    await q(`UPDATE deepdives SET status = 'ready', article = $2, error = NULL, updated_at = now() WHERE item_id = $1`, [itemId, JSON.stringify(article)]);
  } catch (e) {
    await q(`UPDATE deepdives SET status = 'failed', error = $2, updated_at = now() WHERE item_id = $1`, [itemId, (e instanceof Error ? e.message : String(e)).slice(0, 1000)]);
  }
}
