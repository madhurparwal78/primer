// Rubric scored by the worker for one mock answer (or a whole session): five 1-5 dimensions and a 0-100 total.
export type Rubric = { structure: number; specifics: number; metrics: number; relevance: number; communication: number; total: number; strengths: string[]; improve: string[]; betterAnswer: string };

const DIMS = [
  ["structure", "Structure"], ["specifics", "Specifics"], ["metrics", "Numbers"], ["relevance", "Relevance"], ["communication", "Communication"],
] as const;
const num = (x: unknown, max: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(max, Math.max(0, x)) : 0);
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && !!v.trim()) : []);

export function readRubric(v: unknown): Rubric | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.total !== "number") return null;
  return {
    structure: num(o.structure, 5), specifics: num(o.specifics, 5), metrics: num(o.metrics, 5), relevance: num(o.relevance, 5), communication: num(o.communication, 5),
    total: Math.round(num(o.total, 100)), strengths: strs(o.strengths), improve: strs(o.improve), betterAnswer: typeof o.betterAnswer === "string" ? o.betterAnswer : "",
  };
}

export function RubricCard({ r, title = "Score" }: { r: Rubric; title?: string }) {
  return (
    <section className="mock-rubric" data-testid="mock-rubric" aria-label={title}>
      <div className="mock-rubric-head">
        <h3>{title}</h3>
        <p className="mock-total"><strong>{r.total}</strong><span className="meta"> / 100</span></p>
      </div>
      <dl className="mock-bars">
        {DIMS.map(([k, label]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>
              <span className="mock-bar" aria-hidden="true"><i style={{ width: `${(r[k] / 5) * 100}%` }} /></span>
              <span className="meta">{r[k]} of 5</span>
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
