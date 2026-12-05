import { createHash } from "node:crypto";
import { config } from "./config";

const DIM = 384;
type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;
let extractor: Promise<Extractor> | undefined;

function fakeEmbed(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    v[createHash("sha256").update(w).digest().readUInt32BE(0) % DIM] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export async function embed(texts: string[]): Promise<number[][]> {
  if (config.EMBED_MODE === "fake") return texts.map(fakeEmbed);
  extractor ??= import("@huggingface/transformers").then(
    ({ pipeline, env }) => {
      // Default cache lives inside node_modules, which a non-root container can't write; use HF_HOME when set.
      if (process.env.HF_HOME) env.cacheDir = process.env.HF_HOME;
      return pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2") as unknown as Promise<Extractor>;
    },
  );
  const ex = await extractor;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 32) {
    out.push(...(await ex(texts.slice(i, i + 32), { pooling: "mean", normalize: true })).tolist());
  }
  return out;
}

export const cosine = (a: number[], b: number[]): number => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};
