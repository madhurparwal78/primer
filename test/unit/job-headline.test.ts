import { describe, it, expect } from "vitest";
import { jobHeadline } from "@/lib/goals";

describe("jobHeadline", () => {
  it("keeps the role line, not the requirements pasted after it", () => {
    expect(jobHeadline("Junior Data Analyst at Acme Retail. Requirements: SQL (joins), Excel, Tableau.")).toBe("Junior Data Analyst at Acme Retail");
    expect(jobHeadline("Senior Data Analyst - Fintech (Bengaluru, Hybrid)\nAbout the role: …")).toBe("Senior Data Analyst - Fintech (Bengaluru, Hybrid)");
    expect(jobHeadline("Backend Engineer | Remote | Go, Postgres")).toBe("Backend Engineer");
    expect(jobHeadline("\n\n  Python Developer - Web Application Development\n")).toBe("Python Developer - Web Application Development");
  });
});
