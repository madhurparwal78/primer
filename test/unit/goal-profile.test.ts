import { describe, it, expect } from "vitest";
import { goalProfile } from "@/lib/blueprints";

const backend = { roleFamily: "software" as const, level: "mid" as const, region: "india" as const, roleTitle: "Backend Engineer" };

describe("goalProfile: the pasted job decides the role", () => {
  it("a backend engineer preparing for a data-analyst job gets the analyst's role (and their own region)", () => {
    const p = goalProfile({ context: "Junior Data Analyst - Acme Retail\nRequirements: SQL, Excel, Tableau", title: "Prepare for: Junior Data Analyst", level: "intermediate" }, backend);
    expect(p).toMatchObject({ roleFamily: "data", level: "fresher", region: "india" });
  });
  it("the job's role with the saved level when the job title names none", () => {
    expect(goalProfile({ context: "UX Designer, Payments\nDesign the checkout flow", title: "x", level: "intermediate" }, backend))
      .toMatchObject({ roleFamily: "design", level: "mid" });
  });
  it("no job, or a job with no recognisable role: the saved profile", () => {
    expect(goalProfile({ context: null, title: "Learn SQL", level: "beginner" }, backend)).toBe(backend);
    expect(goalProfile({ context: "Barista at a café\nMake coffee", title: "x", level: "beginner" }, backend)).toBe(backend);
  });
});
