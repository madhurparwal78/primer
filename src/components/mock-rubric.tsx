// Rubric scored by the worker for one mock answer (or a whole session): five 1-5 dimensions and a 0-100 total.
// `dimensions` (when the API sends it) relabels the five scores in order, e.g. for technical or system design rounds.
export type Rubric = { scores: number[]; labels: string[]; total: number; strengths: string[]; improve: string[]; betterAnswer: string };

const KEYS = ["structure", "specifics", "metrics", "relevance", "communication"] as const;
const LABELS = ["Structure", "Specifics", "Numbers", "Relevance", "Communication"];
const num = (x: unknown, max: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(max, Math.max(0, x)) : 0);
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && !!v.trim()) : []);
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

export function readRubric(v: unknown, dimensions?: unknown): Rubric | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.total !== "number") return null;
  const dims = strs(o.dimensions).length ? strs(o.dimensions) : strs(dimensions);
  const labels = dims.length === KEYS.length ? dims.map(cap) : LABELS;
  // ponytail: positional mapping onto the five stored keys; switch to keyed scores if the API ever sends them per label.
  const scores = Array.isArray(o.scores) && o.scores.length === KEYS.length ? o.scores.map((x) => num(x, 5)) : KEYS.map((k) => num(o[k], 5));
  return { scores, labels, total: Math.round(num(o.total, 100)), strengths: strs(o.strengths), improve: strs(o.improve), betterAnswer: typeof o.betterAnswer === "string" ? o.betterAnswer : "" };
}

export function RubricCard({ r, title = "Score" }: { r: Rubric; title?: string }) {
  return (
    <section className="mock-rubric" data-testid="mock-rubric" aria-label={title}>
      <div className="mock-rubric-head">
        <h3>{title}</h3>
        <p className="mock-total"><strong>{r.total}</strong><span className="meta"> / 100</span></p>
      </div>
      <dl className="mock-bars">
        {r.labels.map((label, i) => (
          <div key={i}>
            <dt>{label}</dt>
            <dd>
              <span className="mock-bar" aria-hidden="true"><i style={{ width: `${(r.scores[i] / 5) * 100}%` }} /></span>
              <span className="meta">{r.scores[i]} of 5</span>
            </dd>
          </div>
        ))}
      </dl>
      {r.strengths.length > 0 && <div><h4>What worked</h4><ul>{r.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
      {r.improve.length > 0 && <div><h4>What to improve</h4><ul>{r.improve.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
      {r.betterAnswer && (
        <details className="more">
          <summary>A stronger answer</summary>
          <p className="mock-better">{r.betterAnswer}</p>
        </details>
      )}
    </section>
  );
}
