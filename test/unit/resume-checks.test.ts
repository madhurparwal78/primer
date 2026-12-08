import { describe, it, expect } from "vitest";
import { estimatePages, jdMinYears, parseMonth, resumeChecks, yearsFromResume } from "@/lib/resume-checks";
import type { Resume } from "@/lib/types";

const NOW = new Date("2026-12-01T00:00:00Z");
const GOOD: Resume = {
  name: "Ada Lovelace", headline: "Backend engineer", email: "ada@example.com", phone: "+44 20 7946 0958", location: "London, UK",
  links: [{ label: "GitHub", url: "https://github.com/ada" }],
  summary: "Backend engineer building data pipelines with Python and PostgreSQL. Authorized to work in the UK.",
  experience: [
    { company: "Acme", title: "Senior Engineer", location: "London", start: "Mar 2022", end: "Present", bullets: ["Cut p95 latency 40% by caching hot queries in Redis"] },
    { company: "Initech", title: "Engineer", location: "London", start: "Jan 2019", end: "Feb 2022", bullets: ["Built Kafka ingestion handling 2M events a day"] },
  ],
  education: [{ school: "UCL", degree: "BSc Computer Science", start: "2015", end: "2018", details: "" }],
  skills: ["Python", "PostgreSQL", "Kafka", "Redis"],
  projects: [],
};
const opts = { level: "senior" as const, region: "global" as const, now: NOW };

describe("resume checks (deterministic)", () => {
  it("dates, years and JD minimums", () => {
    expect(parseMonth("Mar 2022")).toBe(2022 * 12 + 2);
    expect(parseMonth("2021-07")).toBe(2021 * 12 + 6);
    expect(parseMonth("07/2021")).toBe(2021 * 12 + 6);
    expect(parseMonth("2020")).toBe(2020 * 12);
    expect(parseMonth("Present", NOW)).toBe(2026 * 12 + 11);
    expect(parseMonth("someday")).toBeNull();
    expect(yearsFromResume(GOOD, NOW)).toBe(7.9);
    expect(jdMinYears("We want 5+ years of experience with Go.")).toBe(5);
    expect(jdMinYears("3-5 yrs relevant experience; minimum 4 years in fintech")).toBe(3);
    expect(jdMinYears("Founded 12 years ago. Great team.")).toBeNull();
  });

  it("a clean global resume passes", () => {
    const c = resumeChecks(GOOD, { ...opts, jobText: "Senior Backend Engineer\nRequired: Python, Kafka, Kubernetes. 5+ years of experience." });
    expect(c.parseSafety).toEqual({ ok: true, issues: [] });
    expect(c.skim.issues).toEqual([]);
    expect(c.skim.topThird.split("\n")).toEqual([
      "Ada Lovelace", "Backend engineer", "Senior Engineer at Acme (Mar 2022 - Present)", "Engineer at Initech (Jan 2019 - Feb 2022)", "BSc Computer Science, UCL (2018)",
    ]);
    expect(c.length).toEqual({ estimatedPages: expect.any(Number), recommended: "1-2", ok: true });
    expect(c.regional.issues).toEqual([]);
    expect(c.knockouts).toEqual([]);
    expect(c.searchMatch!.matched).toEqual(expect.arrayContaining(["python", "kafka"]));
    expect(c.searchMatch!.missing).toContain("kubernetes");
    expect(c.searchMatch!.score).toBeGreaterThan(0);
    expect(c.searchMatch!.score).toBeLessThan(100);
    expect(resumeChecks(GOOD, opts).searchMatch).toBeNull();
  });

  it("parse safety: pipes as columns, long lines, icons, missing sections and garbled contact info", () => {
    const bad: Resume = {
      ...GOOD, name: "", email: "ada at example", phone: "call me",
      summary: "Python | SQL | Kafka | Redis", education: [], skills: [],
      experience: [{ ...GOOD.experience[0], bullets: ["★ Led things", "x".repeat(320)] }],
    };
    const c = resumeChecks(bad, opts);
    expect(c.parseSafety.ok).toBe(false);
    expect(c.parseSafety.issues.join("\n")).toMatch(/Pipes or tabs/);
    expect(c.parseSafety.issues.join("\n")).toMatch(/300 characters/);
    expect(c.parseSafety.issues.join("\n")).toMatch(/Icons, emoji/);
    expect(c.parseSafety.issues).toEqual(expect.arrayContaining(["No Education section.", "No Skills section.", "Name is missing.", "Email doesn't look like a valid address."]));
    expect(c.parseSafety.issues.join("\n")).toMatch(/Phone number looks garbled/);
  });

  it("skim: missing current title and dates", () => {
    const c = resumeChecks({ ...GOOD, experience: [{ ...GOOD.experience[0], title: "", start: "" }] }, opts);
    expect(c.skim.issues).toEqual(expect.arrayContaining(["Current title missing", "No dates on your current role"]));
  });

  it("length by level: fresher 1 page, staff 2", () => {
    const long: Resume = { ...GOOD, experience: Array.from({ length: 6 }, (_, i) => ({ ...GOOD.experience[1], start: `${2010 + i}`, end: `${2011 + i}`, bullets: Array(6).fill("y".repeat(180)) })) };
    expect(estimatePages(long)).toBeGreaterThan(1);
    expect(resumeChecks(long, { ...opts, level: "fresher" }).length).toMatchObject({ recommended: "1", ok: false });
    expect(resumeChecks(GOOD, { ...opts, level: "staff" }).length).toMatchObject({ recommended: "2", ok: true });
  });

  it("regional norms: personal details for global roles; CTC/notice belong in Naukri fields for India", () => {
    const personal = { ...GOOD, summary: `${GOOD.summary}\nDate of birth: 1 Jan 1995. Marital status: single. Current CTC 18 LPA, notice period 60 days.` };
    const global = resumeChecks(personal, opts).regional.issues.join("\n");
    expect(global).toMatch(/date of birth/);
    expect(global).toMatch(/marital status/);
    expect(global).toMatch(/CTC/);
    const india = resumeChecks(personal, { ...opts, region: "india" }).regional.issues;
    expect(india).toHaveLength(1);
    expect(india[0]).toMatch(/Naukri/);
    expect(resumeChecks(GOOD, { ...opts, region: "india" }).regional.issues).toEqual([]);
  });

  it("knock-outs: gaps, location and work authorization for global roles, years below the JD minimum", () => {
    const gappy: Resume = {
      ...GOOD, location: "", summary: "Backend engineer.",
      experience: [
        { ...GOOD.experience[0], start: "Jan 2024", end: "Mar 2025" },
        { ...GOOD.experience[1], start: "Jan 2021", end: "Jan 2022" },
      ],
    };
    const k = resumeChecks(gappy, { ...opts, jobText: "Backend Engineer\nMinimum 8 years of experience. Visa sponsorship not available." }).knockouts;
    expect(k).toEqual(expect.arrayContaining([
      { issue: expect.stringMatching(/gap of 24 months \(Jan 2022 to Jan 2024\)/), severity: "high" },
      { issue: expect.stringMatching(/No role for the last 21 months/), severity: "high" },
      { issue: expect.stringMatching(/No location/), severity: "medium" },
      { issue: expect.stringMatching(/work authorization/), severity: "high" },
      { issue: expect.stringMatching(/at least 8 years/), severity: "high" },
    ]));
    // India: no location/authorization knock-outs; profile years override the dates.
    const india = resumeChecks(gappy, { ...opts, region: "india", yearsExperience: 9, jobText: "Minimum 8 years of experience." }).knockouts;
    expect(india.some((x) => /location|authorization|at least/.test(x.issue))).toBe(false);
  });
});
