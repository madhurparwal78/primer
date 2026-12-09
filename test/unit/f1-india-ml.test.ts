import { describe, it, expect } from "vitest";
import { fitScore, levelRegionFit, matchesSearch, regionEligible, searchRegion, titleRelevant, yearsRequired } from "@/lib/jobsearch/search";
import { INDIA_COMPANIES, parseHimalayas, parseJobicy, SOURCES, type ListingIn } from "@/lib/jobsearch/sources";
import { buildTailorResult, jobCompanies, scoreAccepted } from "@/lib/tailor";
import { blueprintVariant, getBlueprint, inferProfile, prepTopics } from "@/lib/blueprints";
import { requiredCategories, questionRounds } from "@/lib/interview";
import { goalLevel } from "@/lib/goals";
import { statusFilter } from "@/lib/applications";
import type { Resume } from "@/lib/types";

const L = (title: string, location: string | null, remote: boolean | null, description = ""): ListingIn =>
  ({ source: "t", externalId: title, title, company: "Co", location, remote, salary: null, url: "https://x.test", description, postedAt: null });

describe("job search: title relevance + region before scoring", () => {
  const mle = { query: "Machine Learning Engineer", location: "Bengaluru", remote: false };
  it("ML role family: MLE/DS/applied scientist/AI engineer in; React, data engineer, annotation gigs out", () => {
    for (const t of ["Machine Learning Engineer II", "Senior MLE", "Data Scientist III", "Applied Scientist", "AI Engineer", "NLP Engineer", "Software Engineer - Machine Learning"]) {
      expect(titleRelevant(L(t, null, null), "Machine Learning Engineer"), t).toBe(true);
    }
    for (const t of ["Senior React Full-stack Developer", "Senior Data Engineer", "AI Data Annotation Specialist", "AI Sales Executive", "Engineering Manager, AI Migration", "Senior Security Engineer AI and Cloud"]) {
      expect(titleRelevant(L(t, null, null, "machine learning engineer"), "Machine Learning Engineer"), t).toBe(false);
    }
    expect(titleRelevant(L("Data Analyst", null, null), "Data Scientist")).toBe(false);
  });
  it("Bengaluru: city aliases and India-wide roles in; other cities and US-only remote out", () => {
    expect(matchesSearch(L("ML Engineer", "Bangalore, Karnataka, India", false), mle, "india")).toBe(true);
    expect(matchesSearch(L("ML Engineer", "India", null), mle, "india")).toBe(true);
    expect(matchesSearch(L("ML Engineer", "Pune, India", false), mle, "india")).toBe(false);
    expect(matchesSearch(L("ML Engineer", "Remote (US/Canada)", true), mle, "india")).toBe(false);
    expect(matchesSearch(L("ML Engineer", "Worldwide", true), mle, "india")).toBe(true);
  });
  it("region eligibility parses location and description restrictions", () => {
    expect(regionEligible(L("x", "USA only", true), "india")).toBe(false);
    expect(regionEligible(L("x", "LATAM, Europe", true), "india")).toBe(false);
    expect(regionEligible(L("x", "APAC", true), "india")).toBe(true);
    expect(regionEligible(L("x", "Germany, India, United States", true), "india")).toBe(true);
    expect(regionEligible(L("x", "Remote", true, "This position is US - Remote Eligible. We operate worldwide."), "india")).toBe(false);
    expect(regionEligible(L("x", "Remote", true, "Candidates must be located in the United States."), "india")).toBe(false);
    expect(regionEligible(L("x", "Remote", true, "EU only. Sorry."), "india")).toBe(false);
    expect(regionEligible(L("x", "Remote", true, "US-based preferred, but we hire remote in India too."), "india")).toBe(true);
    expect(regionEligible(L("x", "Remote", true, "Great team."), "india")).toBe(true);
    expect(regionEligible(L("x", "USA only", true), "global")).toBe(true);
    expect(matchesSearch(L("Data Scientist", "Remote (US/Canada)", true), { query: "Data Scientist", location: null, remote: true }, "india")).toBe(false);
  });
  it("search region: Indian location → india, other location → global, else the profile's", () => {
    expect(searchRegion({ location: "Bengaluru" }, "global")).toBe("india");
    expect(searchRegion({ location: "Berlin" }, "india")).toBe("global");
    expect(searchRegion({ location: null }, "india")).toBe("india");
  });
});

describe("fit score: level and region aware", () => {
  const resume: Resume = { name: "P", headline: "Data Analyst", email: "", phone: "", location: "Bengaluru", links: [], summary: "Python, SQL, machine learning.",
    experience: [{ company: "Acme", title: "Data Analyst", location: "", start: "2021", end: "Present", bullets: ["Built models in Python with scikit-learn"] }],
    education: [], skills: ["Python", "SQL", "Machine Learning"], projects: [] };
  const mid = { level: "mid" as const, region: "india" as const, yearsExperience: 4 };
  it("years required", () => {
    expect(yearsRequired("Requirements: 3+ years of experience in Python. 8+ years experience preferred")).toBe(8);
    expect(yearsRequired("5-8 years of relevant experience")).toBe(5);
    expect(yearsRequired("A 10 year old company. Python.")).toBeNull();
  });
  it("a job asking far more years, a staff title or on-site abroad scores lower than the same job in reach", () => {
    const desc = "Machine learning with Python and SQL.";
    const base = fitScore(resume, { title: "ML Engineer", company: "X", description: `${desc} 3+ years of experience.`, location: "Bengaluru, India", remote: false }, 0.5, mid);
    const far = fitScore(resume, { title: "ML Engineer", company: "X", description: `${desc} 10+ years of experience.`, location: "Bengaluru, India", remote: false }, 0.5, mid);
    const staff = fitScore(resume, { title: "Staff ML Engineer", company: "X", description: desc, location: "Bengaluru, India", remote: false }, 0.5, mid);
    const abroad = fitScore(resume, { title: "ML Engineer", company: "X", description: `${desc} 3+ years of experience.`, location: "Austin, TX", remote: false }, 0.5, mid);
    expect(far.score).toBeLessThan(base.score);
    expect(far.reasons.join(" ")).toMatch(/Asks for 10\+ years/);
    expect(staff.score).toBeLessThan(base.score);
    expect(abroad.score).toBeLessThan(base.score);
    expect(base.score).toBe(fitScore(resume, { title: "ML Engineer", company: "X", description: `${desc} 3+ years of experience.` }, 0.5).score); // in reach: no penalty
    expect(levelRegionFit(mid, { title: "ML Engineer", description: "", location: "Worldwide", remote: true }).factor).toBeLessThan(1);
  });
});

describe("new sources", () => {
  it("Himalayas and Jobicy parse, are default-on and credit the source", () => {
    const h = parseHimalayas({ jobs: [{ title: "Machine Learning Engineer", companyName: "Aidaptive", guid: "https://himalayas.app/companies/a/jobs/mle",
      applicationLink: "https://himalayas.app/companies/a/jobs/mle?utm_source=api", locationRestrictions: ["India"], description: "<p>Build <b>models</b></p>", pubDate: 1796144414, seniority: ["Mid-level"] }] });
    expect(h[0]).toMatchObject({ source: "himalayas", title: "Machine Learning Engineer", company: "Aidaptive", location: "India", remote: true, url: "https://himalayas.app/companies/a/jobs/mle?utm_source=api" });
    expect(h[0].description).toContain("Build models");
    expect(parseHimalayas({ jobs: [{ title: "X", companyName: "Y", guid: "g" }] })[0].location).toBe("Worldwide");
    const j = parseJobicy({ jobs: [{ id: 1, url: "https://jobicy.com/jobs/1-x", jobTitle: "Data Scientist &amp; ML", companyName: "OKX", jobGeo: "APAC,  USA", jobDescription: "<p>Hi</p>", pubDate: "2026-12-08T03:21:36+00:00" }] });
    expect(j[0]).toMatchObject({ source: "jobicy", title: "Data Scientist & ML", location: "APAC, USA", url: "https://jobicy.com/jobs/1-x", postedAt: "2026-12-08T03:21:36.000Z" });
    for (const id of ["himalayas", "jobicy"]) expect(SOURCES.find((s) => s.id === id)!.note).toMatch(/link/i);
  });
  it("curated India company boards: 20-40 unique, valid slugs across the three ATSs", () => {
    expect(INDIA_COMPANIES.length).toBeGreaterThanOrEqual(20);
    expect(INDIA_COMPANIES.length).toBeLessThanOrEqual(40);
    expect(new Set(INDIA_COMPANIES.map((c) => `${c.ats}:${c.slug}`)).size).toBe(INDIA_COMPANIES.length);
    expect(new Set(INDIA_COMPANIES.map((c) => c.ats))).toEqual(new Set(["greenhouse", "lever", "ashby"]));
    for (const c of INDIA_COMPANIES) expect(c.slug).toMatch(/^[a-z0-9][a-z0-9._-]{0,79}$/);
  });
});

describe("tailoring keywords for an ML job", () => {
  const resume: Resume = { name: "Priya", headline: "Data Analyst", email: "", phone: "", location: "Bengaluru, India", links: [],
    summary: "Data analyst with 4 years of experience in Python and SQL in Bengaluru.",
    experience: [{ company: "Paylane", title: "Data Analyst", location: "Bengaluru", start: "2021", end: "Present",
      bullets: ["Built churn and credit risk models in Python with scikit-learn and pandas", "Ran A/B tests on onboarding", "Automated reports with Airflow"] }],
    education: [{ school: "VTU", degree: "B.E. Computer Science", start: "2016", end: "2020", details: "" }],
    skills: ["Python", "SQL", "pandas", "scikit-learn", "Machine Learning", "B.Tech", "Bengaluru"], projects: [] };
  const JD = "Machine Learning Engineer\nNorthwind - Bengaluru, India\nAbout Northwind: Northwind is a fintech in India.\n" +
    "- Build credit risk models (XGBoost, LightGBM) for imbalanced classification\n- Own the ML lifecycle with MLflow, Docker and Kubernetes\n" +
    "- Process data with Spark on Databricks\n- Run A/B tests\nRequirements:\n- 3+ years of Python, SQL and machine learning\n- B.E/B.Tech in Computer Science\n" +
    "Nice to have: PyTorch, LLM/RAG";
  const { result } = buildTailorResult(resume, JD, { skills: { technical: ["Python", "Bengaluru", "B.Tech", "risk", "learning", "Airflow"], functional: ["India"] } });
  it("names the employer; keywords and the skills section never show places, employers, degrees or filler", () => {
    expect(jobCompanies(JD)).toContain("Northwind");
    const terms = result.keywords!.map((k) => k.term);
    for (const bad of ["india", "bengaluru", "northwind", "b.e", "b.tech", "learning", "risk", "python sql"]) expect(terms).not.toContain(bad);
    const section = [...result.skillsSection!.technical, ...result.skillsSection!.functional].map((s) => s.toLowerCase());
    for (const bad of ["bengaluru", "b.tech", "risk", "learning", "india"]) expect(section).not.toContain(bad);
    expect(result.skillsSection!.technical).toEqual(expect.arrayContaining(["Python", "Airflow"]));
  });
  it("real gaps: the ML stack the resume doesn't show", () => {
    expect(result.gaps).toEqual(expect.arrayContaining(["xgboost", "lightgbm", "mlflow", "docker", "kubernetes", "spark", "imbalanced classification", "databricks"]));
    expect(result.gaps).not.toContain("pytorch"); // nice-to-have
    expect(result.keywords!.find((k) => k.term === "python")).toMatchObject({ inResume: true });
  });
  it("score after reflects accepted changes: adding evidenced skills to the Skills list raises it", () => {
    expect(result.skillsToAdd).toEqual(["a/b testing"]); // evidenced in a bullet, missing from Skills
    expect(result.scoreAfter).toBeGreaterThan(result.scoreBefore);
    expect(scoreAccepted(resume, JD, result, [], false, false)).toBe(result.scoreBefore);
    expect(scoreAccepted(resume, JD, result, [], false, true)).toBe(result.scoreAfter);
  });
});

describe("ML blueprints", () => {
  const ids = (...a: Parameters<typeof getBlueprint>) => getBlueprint(...a).rounds.map((r) => r.id);
  it("MLE: OA, ML fundamentals, ML coding, ML system design (mid+), project, MLOps, behavioral", () => {
    expect(ids("data", "mid", "india", "Machine Learning Engineer")).toEqual(
      ["screen", "online_assessment", "ml_fundamentals", "ml_coding", "ml_system_design", "ml_project", "mlops", "behavioral", "role"]);
    expect(ids("software", "senior", "global", "Senior MLE")).toContain("ml_system_design");
    expect(ids("data", "fresher", "india", "ML Engineer Intern")).not.toContain("ml_system_design");
    const b = getBlueprint("data", "mid", "india", "Machine Learning Engineer");
    expect(b.variant).toBe("ml_engineer");
    expect(requiredCategories("intermediate", "Machine Learning Engineer", null, questionRounds(b))).toContain("system_design");
    expect(prepTopics(b, 20)).toEqual(expect.arrayContaining(["ML system design framework", "Implement logistic regression from scratch"]));
  });
  it("Data Scientist: SQL, stats/probability, ML, product case, behavioral; analysts keep the analyst loop", () => {
    expect(ids("data", "mid", "india", "Data Scientist")).toEqual(["screen", "sql", "stats", "ml", "product_case", "behavioral", "role"]);
    expect(ids("data", "mid", "india", "Data Analyst")).toEqual(ids("data", "mid", "india"));
    expect(getBlueprint("product", "mid", "india", "Machine Learning Engineer").variant).toBeUndefined();
  });
  it("variant: the first title naming a role wins (job title, then profile title)", () => {
    expect(blueprintVariant("Prepare for: Data Analyst", "Machine Learning Engineer")).toBeNull();
    expect(blueprintVariant(null, "Interview prep: Priya Sharma", "ML Engineer")).toBe("ml_engineer");
    expect(blueprintVariant("Applied Scientist, Ads")).toBe("ml_engineer");
    expect(inferProfile("Machine Learning Engineer\nBengaluru", "intermediate")).toEqual({ roleFamily: "data", level: "mid", region: "india", roleTitle: "Machine Learning Engineer" });
  });
});

describe("goal level and application filters", () => {
  it("job/interview goals take the profile's level, else the job's years, else the request", () => {
    expect(goalLevel({ level: "mid" }, "Junior role", "beginner")).toBe("intermediate");
    expect(goalLevel({ level: "senior" }, null)).toBe("advanced");
    expect(goalLevel(null, "We need 6+ years of experience", "beginner")).toBe("advanced");
    expect(goalLevel(null, "2+ years of experience", "beginner")).toBe("intermediate");
    expect(goalLevel(null, "No years stated", "beginner")).toBe("beginner");
    expect(goalLevel(null, null)).toBe("intermediate");
  });
  it("status filter: one, list, active; invalid → null", () => {
    expect(statusFilter(null)).toBe("all");
    expect(statusFilter("active")).toEqual(["saved", "applied", "interviewing"]);
    expect(statusFilter("applied,offer")).toEqual(["applied", "offer"]);
    expect(statusFilter("bogus")).toBeNull();
  });
});
