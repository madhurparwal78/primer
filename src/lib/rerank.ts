import { config } from "@/lib/config";

// Local cross-encoder (Xenova/ms-marco-MiniLM-L-6-v2, ~23 MB q8, ~100 ms per 20 pairs on CPU), $0.
// NB: run it as AutoModelForSequenceClassification and read the raw logit; the text-classification pipeline
// softmaxes a single logit to 1.0 for every passage (a silent no-op reranker).
type Scorer = (query: string, docs: string[]) => Promise<number[]>;
let scorer: Promise<Scorer> | undefined;

async function load(): Promise<Scorer> {
  const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import("@huggingface/transformers");
  if (process.env.HF_HOME) env.cacheDir = process.env.HF_HOME; // node_modules isn't writable in the container (see embed.ts)
  const id = "Xenova/ms-marco-MiniLM-L-6-v2";
  const tokenizer = await AutoTokenizer.from_pretrained(id);
  const model = await AutoModelForSequenceClassification.from_pretrained(id, { dtype: "q8" });
  return async (query, docs) => {
    const inputs = tokenizer(new Array(docs.length).fill(query), { text_pair: docs, padding: true, truncation: true });
    const { logits } = (await model(inputs)) as { logits: { tolist(): number[][] } };
    return logits.tolist().map(([x]) => x);
  };
}

/** Relevance scores (higher = better) or null when unavailable (fake embeddings in tests, model download failure). */
export async function rerankScores(query: string, docs: string[]): Promise<number[] | null> {
  if (config.EMBED_MODE !== "local" || !docs.length) return null;
  try {
    scorer ??= load();
    return await (await scorer)(query, docs);
  } catch (e) {
    console.warn("[rerank] unavailable, keeping vector order:", e);
    scorer = undefined;
    return null;
  }
}
