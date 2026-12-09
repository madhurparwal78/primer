import { describe, expect, it } from "vitest";
import { PLATFORMS, PLATFORM_IDS, platformView, rankPlatforms, relevance } from "@/lib/platforms";
import { consistency, emptyProfile, overLimits, parsePastedProfile, platformChecks } from "@/lib/platform-profiles";
import { parseMonth, splitRange } from "@/lib/resume-checks";
import { RESUME } from "./resume.test";

describe("platform registry", () => {
  it("each rule id names exactly one check item, on every platform", () => {
    for (const id of PLATFORM_IDS) {
      const items = new Map<string, Set<string>>();
      for (const r of PLATFORMS[id].rules) items.set(r.id, (items.get(r.id) ?? new Set()).add(r.item ?? [r.field ?? r.id].flat()[0]));
      for (const [rule, s] of items) expect([id, rule, s.size]).toEqual([id, rule, 1]);
    }
  });
  it("import steps live next to each import format", () => {
    for (const id of PLATFORM_IDS) {
      const v = platformView(id);
      expect(v.importSteps.map((x) => x.format)).toEqual(v.importFormats);
      for (const x of v.importSteps) expect(x.steps.length).toBeGreaterThan(0);
    }
    expect(platformView("linkedin").importSteps[0].steps.join(" ")).toMatch(/Save to PDF/);
  });
  it("ranking: ties by category; campus boards optional past fresher; freelance only for freelance/contract titles", () => {
    const ranked = rankPlatforms({ roleFamily: "software", region: "india" });
    const order = (c: string) => ["network", "job_board", "startup", "proof_of_skill", "portfolio", "campus", "freelance"].indexOf(c);
    for (let i = 1; i < ranked.length; i++) if (ranked[i].relevance === ranked[i - 1].relevance) expect(order(ranked[i].category)).toBeGreaterThanOrEqual(order(ranked[i - 1].category));
    expect(relevance(PLATFORMS.internshala, { roleFamily: "software", region: "india", level: "mid" })).toBe("optional");
    expect(relevance(PLATFORMS.internshala, { roleFamily: "software", region: "india", level: "fresher" })).toBe("useful");
    expect(relevance(PLATFORMS.internshala, { roleFamily: "software", region: "india" })).toBe("useful"); // level unknown
    expect(relevance(PLATFORMS.upwork, { roleFamily: "software", roleTitle: "Backend Engineer" })).toBe("optional");
    expect(relevance(PLATFORMS.upwork, { roleFamily: "software", roleTitle: "Freelance React developer" })).toBe("useful");
    expect(relevance(PLATFORMS.upwork, { roleFamily: "software", roleTitle: "Contract data engineer" })).toBe("useful");
  });
});

describe("platform import and save limits", () => {
  it("splits 'Label: value | Label: value' lines by declared labels; keeps a headline that contains '|'", () => {
    const p = parsePastedProfile("Resume headline: Backend engineer, 4 years of Java and Spring | Notice period: 30 days | Current location: Pune", "naukri").profile;
    expect(p.headline).toBe("Backend engineer, 4 years of Java and Spring");
    expect(p.extras.noticePeriod).toBe("30 days");
    expect(p.location).toBe("Pune");
    expect(parsePastedProfile("Headline: Engineer | Python, Go", "linkedin").profile.headline).toBe("Engineer | Python, Go");
    expect(parsePastedProfile("Bio: Backend engineer | Pinned repositories: acme/api, acme/cli", "github").profile.extras.pinned).toBe("acme/api, acme/cli");
  });
  it("overLimits names every field over the platform's limits", () => {
    const p = { ...emptyProfile("upwork"), headline: "x".repeat(71), skills: Array.from({ length: 16 }, (_, i) => `s${i}`), extras: { hourlyRate: "y".repeat(51) },
      experience: [{ title: "t", company: "c", dates: "2020 - 2021", description: "z".repeat(2001) }] };
    expect(overLimits("upwork", p).map((o) => [o.label, o.max, o.unit])).toEqual([["Title", 70, "characters"], ["Skills", 15, "items"], ["Hourly rate", 50, "characters"], ["Employment history", 2000, "characters"]]);
    expect(overLimits("upwork", { ...emptyProfile("upwork"), headline: "x".repeat(70) })).toEqual([]);
  });
});

describe("date ranges and plural copy", () => {
  const now = new Date("2026-12-09T00:00:00Z");
  it("accepts -, en dash, em dash, to, till and present/current", () => {
    for (const [d, a, b] of [["Jan 2020 - Mar 2022", "Jan 2020", "Mar 2022"], ["Jan 2020 – Present", "Jan 2020", "Present"], ["2019—2021", "2019", "2021"],
      ["Mar 2020 to current", "Mar 2020", "current"], ["2018 till now", "2018", "now"], ["2020-03 - 2021-05", "2020-03", "2021-05"], ["Jan 2020 - Present (2 yrs)", "Jan 2020", "Present"]]) {
      expect(splitRange(d)).toEqual([a, b]);
    }
    expect(parseMonth(splitRange("Mar 2020 to current")[1], now)).toBe(2026 * 12 + 11);
  });
  it("consistency counts as '1 mismatch' / '2 mismatches'", () => {
    const resume = { ...RESUME, experience: [{ ...RESUME.experience[0], start: "Jan 2020", end: "" }] };
    const role = resume.experience[0];
    const p = { ...emptyProfile("linkedin"), updatedAt: now.toISOString(), experience: [{ title: role.title, company: role.company, dates: "Jan 2020 — Present", description: "" }] };
    expect(consistency(p, resume, now)).toEqual([]);
    const off = { ...p, experience: [{ ...p.experience[0], dates: "Jan 2018 to Present" }] };
    const item = platformChecks(off, { resume, now }).items.find((i) => i.id === "consistency")!;
    expect(item.fix).toMatch(/^Fix 1 mismatch,/);
  });
});
