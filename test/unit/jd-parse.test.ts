import { describe, it, expect } from "vitest";
import { listingSkills } from "@/lib/skills";

const JD = `Senior Data Analyst - Fintech (Bengaluru, Hybrid)
About the role: You will turn payments data into decisions for product and risk teams.
Requirements:
- 4+ years in analytics; strong SQL (window functions, CTEs) and Python (pandas, NumPy)
- Build dashboards in Tableau or Power BI; experience with Looker is a plus
- A/B testing, hypothesis testing and regression; working knowledge of statistics
- Data modeling with dbt on Snowflake or BigQuery; Airflow for orchestration
Nice to have: Spark, machine learning basics, fraud analytics, Git.`;

describe("job description keywords", () => {
  const w = Object.fromEntries(listingSkills(JD, "").map((t) => [t.term, t.weight]));
  it("finds the required skills, including SQL depth and stats", () => {
    for (const t of ["sql", "window functions", "cte", "python", "pandas", "numpy", "tableau", "power bi", "a/b testing", "hypothesis testing",
      "regression", "statistics", "data modeling", "dbt", "snowflake", "bigquery", "airflow"]) expect(w[t], t).toBe(1);
  });
  it("'X is a plus' marks only its own clause; a 'Nice to have:' line is all nice-to-have", () => {
    expect(w.looker).toBe(0.5);
    for (const t of ["spark", "machine learning", "git"]) expect(w[t], t).toBe(0.5);
  });
  it("drops a bare term a more specific match already covers", () => {
    expect(w.testing).toBeUndefined();
  });
});
