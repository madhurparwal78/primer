import { describe, expect, it } from "vitest";
import { asMethod, gerund, scoreBullet } from "@/lib/bullet-coach";

describe("bullet coach phrasing (QA)", () => {
  it("strips 'responsible for' instead of 'by responsible for working…'", () => {
    expect(asMethod("Responsible for working with stakeholders")).toBe("working with stakeholders");
    expect(scoreBullet("Responsible for working with stakeholders")?.hint).toBe("Try: Accomplished [result] as measured by [number], by working with stakeholders.");
  });
  it("converts coordinated past-tense verbs: 'by cleaning and analysing', never 'by cleaning and analysed'", () => {
    expect(asMethod("Cleaned and analysed sales data")).toBe("cleaning and analysing sales data");
    expect(asMethod("Designed, built and deployed a churn model")).toBe("designing, building and deploying a churn model");
  });
  it("gerunds: e-drop, doubling and irregulars come out right", () => {
    expect(["created", "planned", "studied", "led", "agreed", "used"].map(gerund)).toEqual(["creating", "planning", "studying", "leading", "agreeing", "using"]);
    expect(gerund("data")).toBeNull();
  });
  it("'in Python (scikit-learn…)' is a method", () => {
    expect(scoreBullet("Built a churn model in Python (scikit-learn, pandas)")?.method).toBe(true);
    expect(scoreBullet("Reported results in March")?.method).toBe(false);
    expect(asMethod("Built a churn model in Python (scikit-learn, pandas)")).toBe("building a churn model in Python (scikit-learn, pandas)");
  });
});
