import { describe, expect, it } from "vitest";
import { canonicalCompetency, StoryBody, tidy, unresolvedFields } from "@/lib/stories";

describe("story bank fixes (QA)", () => {
  it("finds unresolved placeholders like '[what did you decide and why?]'", () => {
    expect(unresolvedFields({ title: "Churn model", situation: "Churn was rising.", task: "Own it.", action: "I chose XGBoost. [what did you decide and why?]", result: "[add detail]", metrics: ["[number]"] }))
      .toEqual(["action", "result", "metrics"]);
    expect(unresolvedFields({ title: "Churn model", situation: "Churn rose [in 2023].", task: "", action: "I chose XGBoost because it handled missing values.", result: "Churn fell 8%.", metrics: [] }))
      .toEqual(["situation"]); // any [bracketed words] count: the user must decide
    expect(unresolvedFields({ title: "x", situation: "a [1] citation-free text", task: "", action: "", result: "", metrics: [] })).toEqual([]);
  });
  it("dedupes competencies to the canonical list", () => {
    expect(canonicalCompetency("customer focus")).toBe("customer");
    expect(canonicalCompetency("teamwork")).toBe("collaboration");
    expect(canonicalCompetency("Collaboration")).toBe("collaboration");
    expect(canonicalCompetency("heroism")).toBeNull();
    const body = StoryBody.parse({ title: "t", competencies: ["customer", "customer focus", "teamwork", "collaboration"] });
    expect(body.competencies).toEqual(["customer", "collaboration"]);
    expect(StoryBody.safeParse({ title: "t", competencies: ["heroism"] }).success).toBe(false);
  });
  it("fixes copy spacing ('ownership .')", () => {
    expect(tidy("I took ownership . Then , we shipped ( fast ) !")).toBe("I took ownership. Then, we shipped (fast)!");
    expect(StoryBody.parse({ title: "t", action: "I took ownership ." }).action).toBe("I took ownership.");
  });
  it("drafts default off", () => {
    expect(StoryBody.parse({ title: "t" }).draft).toBe(false);
  });
});
