import { describe, it, expect } from "vitest";
import { keywords, ResumeSchema, resumeText } from "@/lib/resume";
import { cleanTopics } from "@/lib/research/pipeline";
import type { Resume } from "@/lib/types";

export const RESUME: Resume = {
  name: "Ada", headline: "Backend engineer", email: "ada@example.com", phone: "", location: "Berlin",
  links: [{ label: "GitHub", url: "https://github.com/ada" }],
  summary: "Builds data pipelines with Python and PostgreSQL.",
  experience: [{ company: "Acme", title: "Engineer", location: "", start: "2020", end: "now", bullets: ["Shipped machine learning features", "Ran Kafka"] }],
  education: [], skills: ["Python", "SQL", "Docker"], projects: [{ name: "Tiny DB", url: "", bullets: ["B-tree storage engine"] }],
};

describe("resume", () => {
  it("schema accepts a valid resume and rejects non-http urls", () => {
    expect(ResumeSchema.safeParse(RESUME).success).toBe(true);
    expect(ResumeSchema.safeParse({ ...RESUME, links: [{ label: "x", url: "javascript:alert(1)" }] }).success).toBe(false);
    expect(ResumeSchema.safeParse({ ...RESUME, projects: [{ name: "p", url: "ftp://x", bullets: [] }] }).success).toBe(false);
  });
  it("keywords: repeated bigrams for multiword skills, short skills kept, boilerplate dropped, deterministic", () => {
    const jd = "Senior engineer. Machine learning, machine learning ops. Python, SQL, AWS, Go. 5+ years experience with Python and SQL.";
    const k = keywords(jd);
    expect(k[0]).toBe("machine learning");
    expect(k).toEqual(expect.arrayContaining(["python", "sql", "aws", "go"]));
    expect(k).not.toContain("experience");
    expect(k).not.toContain("years");
    expect(keywords(jd)).toEqual(k);
  });
  it("resumeText covers skills, bullets and projects", () => {
    expect(resumeText(RESUME)).toContain("machine learning");
    expect(resumeText(RESUME)).toContain("B-tree");
  });
});

describe("cleanTopics", () => {
  it("sanitizes names and dedupes case-insensitively", () => {
    expect(cleanTopics([{ name: "K:ubernetes" }, { name: "kubernetes " }, { name: "  Sourdough   starters." }]).map((t) => t.name))
      .toEqual(["Kubernetes", "Sourdough starters"]);
  });
});
