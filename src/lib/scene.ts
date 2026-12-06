import { z } from "zod";
import { clip, stripEmoji } from "@/lib/rag";
import type { Scene } from "@/lib/types";

const coord = z.number().finite().min(0).max(100);
const id = z.string().trim().min(1).max(40);
const label = z.string().trim().min(1).max(80);

const ElementSchema = z.discriminatedUnion("type", [
  z.object({ id, type: z.literal("text"), text: z.string().trim().min(1).max(160), x: coord, y: coord, size: z.enum(["sm", "md", "lg"]).optional() }),
  z.object({ id, type: z.literal("box"), label, x: coord, y: coord, w: coord.optional(), h: coord.optional() }),
  z.object({ id, type: z.literal("circle"), label: label.optional(), x: coord, y: coord, r: z.number().finite().min(0.5).max(50).optional() }),
  z.object({ id, type: z.literal("arrow"), from: id, to: id, label: label.optional() }),
  z.object({ id, type: z.literal("math"), tex: z.string().trim().min(1).max(200), x: coord, y: coord }),
  z.object({ id, type: z.literal("bar"), label, value: z.number().finite(), x: coord, y: coord }),
]);

/** Visible text: something a learner can read (letters or digits, not just punctuation/emoji). */
const readable = (t: string | undefined) => !!t && /[\p{L}\p{N}]/u.test(t);
export const isLabeled = (e: Scene["elements"][number]) =>
  e.type === "text" ? readable(e.text) : e.type === "math" ? readable(e.tex) : e.type === "arrow" ? readable(e.label) : readable(e.label);

/** A "math" element that is really a phrase ("Faster response") renders badly as LaTeX: plain words with no TeX syntax. */
export const isPlainPhrase = (tex: string) => !/[\\^_{}$=+*/<>|]/.test(tex) && /\p{L}{3,}\S*\s+(?:\S+\s+)*\p{L}{3,}/u.test(tex);

const StepSchema = z.object({
  caption: z.string().trim().min(1).max(160),
  show: z.array(id),
  hide: z.array(id).optional(),
  highlight: z.array(id).optional(),
});

/** Rules from types.ts: <= 20 elements, <= 8 steps, unique ids, arrow endpoints and step ids must exist. */
export const SceneSchema: z.ZodType<Scene> = z
  .object({ title: z.string().trim().min(1).max(120), elements: z.array(ElementSchema).min(1).max(20), steps: z.array(StepSchema).min(1).max(8) })
  .superRefine((s, ctx) => {
    const ids = new Set<string>();
    for (const e of s.elements) {
      if (ids.has(e.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${e.id}` });
      ids.add(e.id);
    }
    for (const e of s.elements) {
      if (e.type === "arrow" && (!ids.has(e.from) || !ids.has(e.to))) ctx.addIssue({ code: "custom", message: `arrow ${e.id} has a dangling endpoint` });
    }
    const labeled = new Set(s.elements.filter(isLabeled).map((e) => e.id));
    for (const e of s.elements) {
      if ((e.type === "box" || e.type === "circle") && !labeled.has(e.id)) ctx.addIssue({ code: "custom", message: `${e.type} ${e.id} has no label` });
    }
    if (labeled.size < 2) ctx.addIssue({ code: "custom", message: "fewer than 2 labeled elements" });
    for (const st of s.steps) {
      for (const x of [...st.show, ...(st.hide ?? []), ...(st.highlight ?? [])]) {
        if (!ids.has(x)) ctx.addIssue({ code: "custom", message: `step references unknown id ${x}` });
      }
      if (!st.show.some((x) => labeled.has(x))) ctx.addIssue({ code: "custom", message: `step "${st.caption}" shows no text` });
    }
  });

/**
 * Small models drift (x: 104, a 200-char caption, a box without its label, null fields). Repair before the strict
 * check: clamp coordinates, clip captions, drop null fields, drop individually invalid elements, then arrows whose
 * endpoints are gone and step ids that no longer exist. Unlabeled boxes/circles are dropped (empty shapes teach
 * nothing), "math" phrases become "text", and steps that show no readable element are dropped. Null when < 2 labeled
 * elements or no step is left.
 */
export function parseScene(raw: unknown): Scene | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { title?: unknown; elements?: unknown; steps?: unknown };
  if (!Array.isArray(r.elements) || !Array.isArray(r.steps)) return null;
  const clamp = (v: unknown) => (typeof v === "number" ? Math.min(100, Math.max(0, v)) : v);
  const seen = new Set<string>();
  let elements = r.elements
    .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
    .map((e) => Object.fromEntries(Object.entries({ ...e, x: clamp(e.x), y: clamp(e.y) })
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, typeof v === "string" && (k === "text" || k === "label") ? stripEmoji(v).trim() : v])))
    .map((e): Record<string, unknown> => (e.type === "math" && typeof e.tex === "string" && isPlainPhrase(e.tex)
      ? (({ tex, ...rest }) => ({ ...rest, type: "text", text: String(tex).trim() }))(e) : e))
    .filter((e) => {
      const ok = ElementSchema.safeParse(e).success && !seen.has(String(e.id));
      if (ok) seen.add(String(e.id));
      return ok;
    })
    .filter((e) => (e.type !== "box" && e.type !== "circle") || readable(e.label as string | undefined))
    .slice(0, 20) as Scene["elements"];
  const ids = () => new Set(elements.map((e) => e.id));
  elements = elements.filter((e) => e.type !== "arrow" || (ids().has(e.from) && ids().has(e.to)));
  const have = ids();
  const labeled = new Set(elements.filter(isLabeled).map((e) => e.id));
  const keep = (xs: unknown) => (Array.isArray(xs) ? xs.filter((x): x is string => typeof x === "string" && have.has(x)) : undefined);
  const steps = r.steps
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && typeof s.caption === "string" && s.caption.trim() !== "")
    .map((s) => ({
      caption: clip(String(s.caption), 160), show: keep(s.show) ?? [],
      ...(keep(s.hide)?.length ? { hide: keep(s.hide) } : {}), ...(keep(s.highlight)?.length ? { highlight: keep(s.highlight) } : {}),
    }))
    .filter((s) => s.show.some((x) => labeled.has(x)))
    .slice(0, 8);
  if (labeled.size < 2 || !steps.length) return null;
  const parsed = SceneSchema.safeParse({ title: typeof r.title === "string" ? clip(r.title, 120) : "", elements, steps });
  return parsed.success ? parsed.data : null;
}

/** Plain mermaid label: no quotes, brackets, backticks, pipes, HTML or entities. */
const plainLabel = (s: string, max: number) =>
  clip(s.replace(/<[^>]*>/g, " ").replace(/&[#\w]+;/g, " ").replace(/["'`[\](){}<>|#;\\]/g, " "), max);

/**
 * Rebuild LLM mermaid into a safe subset: `flowchart TD|LR`, alnum node ids, plain bracket labels, `-->` edges with
 * optional plain `|labels|`, at most 15 nodes. Anything else (other diagram types, no edges, too big) → null.
 * (Rebuilding from parsed nodes/edges is more robust than patching the text; see README research notes.)
 */
export function sanitizeMermaid(raw: string | null | undefined, maxNodes = 15): string | null {
  if (!raw) return null;
  const lines = raw.replace(/```(?:mermaid)?/g, "").split(/\n|;/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  const head = lines.shift()?.match(/^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i);
  if (!head) return null;
  const dir = /^(LR|RL)$/i.test(head[1]) ? "LR" : "TD";
  const nodes = new Map<string, string>(); // id -> label
  const edges: { from: string; to: string; label: string }[] = [];
  const nodeOf = (part: string): string | null => {
    const m = part.trim().match(/^([\p{L}\p{N}_.-]+)\s*(?:[[({>]+\s*"?(.*?)"?\s*[\])}]+)?$/u);
    if (!m) return null;
    let nid = m[1].replace(/[^A-Za-z0-9]/g, "");
    if (!nid || /^\d/.test(nid) || /^(end|graph|flowchart|subgraph|style|class|classDef|click|default)$/i.test(nid)) nid = `n${nid}`;
    const lbl = m[2] !== undefined ? plainLabel(m[2], 60) : "";
    if (!nodes.has(nid) || (lbl && !nodes.get(nid))) nodes.set(nid, lbl);
    return nid;
  };
  // Arrow forms: A --> B, A --- B, A -.-> B, A ==> B, A -->|label| B, A -- label --> B
  const ARROW = /\s*(?:--\s+([^-|>][^>]*?)\s+-->|-->\s*\|([^|]*)\||-\.->|==>|-->|---)\s*/g;
  for (const line of lines) {
    if (/^(classDef|class|style|linkStyle|subgraph|end|click|direction)\b/i.test(line)) continue;
    const parts: string[] = [];
    const labels: string[] = [];
    let last = 0;
    for (const m of line.matchAll(ARROW)) {
      parts.push(line.slice(last, m.index));
      labels.push(m[1] ?? m[2] ?? "");
      last = m.index! + m[0].length;
    }
    parts.push(line.slice(last));
    const ids = parts.map(nodeOf);
    if (ids.some((x) => x === null)) continue; // unparseable statement: drop it rather than emit broken syntax
    for (let i = 0; i < labels.length; i++) edges.push({ from: ids[i]!, to: ids[i + 1]!, label: plainLabel(labels[i], 40) });
  }
  if (nodes.size < 2 || nodes.size > maxNodes || !edges.length) return null;
  return [
    `flowchart ${dir}`,
    ...[...nodes].map(([nid, lbl]) => `  ${nid}[${lbl || nid}]`),
    ...edges.map((e) => `  ${e.from} -->${e.label ? `|${e.label}|` : ""} ${e.to}`),
  ].join("\n");
}
