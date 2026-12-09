import { describe, expect, it } from "vitest";
import { llmObject } from "@/lib/llm";
import { buildPrep, prepPrompt, strongestResult } from "@/lib/jobsearch/prep";
import { z } from "zod";
import { RESUME } from "./resume.test";
import type { Resume } from "@/lib/types";

const resume: Resume = {
  ...RESUME,
  experience: [{ company: "Acme", title: "Data Scientist", location: "", start: "2021", end: "now", bullets: [
    "Organised the team offsite for 40 people",
    "Built a churn model in Python (scikit-learn), cutting monthly churn 8% and saving ₹1.2 crore a year",
    "Led the 2021 migration to Airflow",
  ] }],
};
const JD = "Data Scientist, fraud and churn analytics. Build machine learning models in Python and scikit-learn to reduce churn.";

describe("cover letter carries the strongest relevant quantified result (QA)", () => {
  it("picks by metric presence + JD overlap, never a bare year or an unrelated number", () => {
    expect(strongestResult(resume, JD)).toMatch(/churn model/);
    expect(strongestResult({ ...resume, experience: [{ ...resume.experience[0], bullets: ["Led the 2021 migration to Airflow"] }] }, JD)).toBeNull();
  });
  it("the prompt requires it, and the letter gets it even when the model leaves it out (mock LLM)", async () => {
    expect(prepPrompt(resume, JD)).toMatch(/MUST include this result.*cutting monthly churn 8%/);
    const { output } = await llmObject(z.object({ coverLetter: z.string(), answers: z.array(z.object({ question: z.string(), answer: z.string() })).optional() }), { task: "apply-prep" }, "s", prepPrompt(resume, JD));
    const r = buildPrep(resume, JD, output, { company: "Acme", role: "Data Scientist" });
    expect(r.coverLetter).toContain("cutting monthly churn 8% and saving ₹1.2 crore a year");
    expect(r.coverLetter).not.toMatch(/Google|300/);
    expect(r.coverLetter.indexOf("churn")).toBeLessThan(r.coverLetter.search(/Sincerely/));
  });
  it("no duplicate when the model already used it", () => {
    const letter = "Dear Hiring Manager,\n\nAt Acme I built a churn model in Python (scikit-learn), cutting monthly churn 8% and saving ₹1.2 crore a year.\n\nSincerely,\nAda";
    const r = buildPrep(resume, JD, { coverLetter: letter }, { company: "Acme", role: "Data Scientist" });
    expect(r.coverLetter.match(/8%/g)).toHaveLength(1);
  });
});
