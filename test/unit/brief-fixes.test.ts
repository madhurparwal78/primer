import { describe, expect, it } from "vitest";
import { buildBrief, smallCompanyPages, whyFromJob } from "@/lib/brief";
import type { RawItem } from "@/lib/types";
import { RESUME } from "./resume.test";

const JD = [
  "About the role",
  "Our team builds the fraud detection platform that protects 2 million small merchants in India.",
  "You will design machine learning models in Python and ship them with our engineers.",
  "Requirements: Python, SQL, 3+ years.",
].join("\n");
const resume = { ...RESUME, skills: ["Python", "SQL", "Kafka"] };

describe("brief for a small company (QA: 0 sources)", () => {
  it("falls back to the company's own pages via web search, never LinkedIn", async () => {
    const page = (url: string, title: string, text: string): RawItem => ({ type: "article", url, title, text, source: "searxng" });
    const search = async (q: string) => q.endsWith("about")
      ? [page("https://www.linkedin.com/company/tinyco", "TinyCo | LinkedIn", "TinyCo builds fraud tools."), page("https://tinyco.in/about", "About TinyCo", "TinyCo builds fraud tools for merchants.")]
      : q.endsWith("careers") ? [page("https://boards.greenhouse.io/tinyco", "TinyCo jobs", "TinyCo is hiring."), page("https://blog.example/other", "Unrelated", "Nothing here.")]
      : [page("https://tinyco.in/products", "TinyCo Shield", "TinyCo Shield scores payments in real time.")];
    const pages = await smallCompanyPages("TinyCo", null, search);
    expect(pages.map((p) => p.url)).toEqual(["https://tinyco.in/about", "https://tinyco.in/products"]);
  });
  it("says clearly what is missing and derives why-us from the JD", () => {
    const { brief } = buildBrief({ whyUs: "I want to help." }, { company: "TinyCo", role: "Data Scientist", jobText: JD, resume, profile: "", sources: [], news: [] });
    expect(brief.company.missing).toEqual(["company overview", "products", "mission and values", "interview process", "recent news"]);
    expect(brief.company.notice).toMatch(/Not found in public sources: .*interview process.*Ask the recruiter/);
    expect(brief.whyUsBasis).toBe("job_description");
    expect(brief.whyUs).toMatch(/fraud detection platform that protects 2 million small merchants/);
    expect(brief.whyUs).toMatch(/Python, SQL/);
    expect(brief.whyUs).not.toMatch(/\[add detail\]|I want to help/);
  });
  it("whyFromJob needs a JD", () => {
    expect(whyFromJob("TinyCo", "", resume)).toBeNull();
  });
});
