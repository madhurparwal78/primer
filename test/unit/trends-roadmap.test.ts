import { describe, it, expect } from "vitest";
import { CAREER_LEVELS, getBlueprint, REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import { compareWindows, MIN_SAMPLE, relevantNews, skillWindow, zCrit } from "@/lib/trends";
import { buildRoadmap } from "@/lib/roadmap";
import { ProfileSchema } from "@/lib/profile";

const posting = (skills: string) => ({ title: "Software Engineer", company: "Acme", description: `Requirements:\n- ${skills}` });
const many = (n: number, skills: string) => Array.from({ length: n }, () => posting(skills));

describe("trends: skill windows", () => {
  it("counts each posting once per lexicon skill and ignores the company's own name", () => {
    const w = skillWindow([posting("Python, Python and SQL"), posting("Snowflake and SQL"), { ...posting("Snowflake"), company: "Snowflake" }]);
    expect(w).toEqual({ sampleSize: 3, skills: { python: 1, sql: 2, snowflake: 1 } });
  });

  it("shares, change in points, rising/declining only when significant; null change below the sample threshold", () => {
    const cur = skillWindow([...many(30, "Python and Kubernetes"), ...many(10, "Python")]); // k8s 75%
    const prev = skillWindow([...many(10, "Python and Kubernetes"), ...many(30, "Python and Java")]); // k8s 25%, java 75%
    const t = compareWindows(cur, prev);
    expect(t.sampleSize).toBe(40);
    expect(t.skills.find((s) => s.skill === "kubernetes")).toEqual({ skill: "kubernetes", postings: 30, share: 75, change: 50 });
    expect(t.skills.find((s) => s.skill === "python")!.change).toBe(0);
    expect(t.rising).toEqual(["kubernetes"]);
    expect(t.declining).toEqual([]); // java: gone from the current window, so not tested (needs 5+ postings in both)
    const small = compareWindows(skillWindow(many(MIN_SAMPLE - 1, "Go")), prev);
    expect(small.skills.every((s) => s.change === null) && !small.rising.length).toBe(true);
    expect(small.notes.join(" ")).toMatch(/Small sample/);
    expect(compareWindows(cur, null).notes.join(" ")).toMatch(/No snapshot from 30 days ago/);
    expect(compareWindows(cur, null).skills.every((s) => s.change === null)).toBe(true);
  });

  it("Bonferroni: the critical z grows with the number of skills tested; 5+ postings in both windows to be tested", () => {
    expect(zCrit(0.05)).toBeCloseTo(1.96, 2);
    expect(zCrit(0.005)).toBeCloseTo(2.807, 2);
    // k8s 20/40 -> 30/40: z ~ 2.24, above 1.96 (one skill tested) but below zCrit(0.05 / 11) ~ 2.84
    const one = compareWindows(skillWindow([...many(30, "Kubernetes"), ...many(10, "Rust")]), skillWindow([...many(20, "Kubernetes"), ...many(20, "Rust")]));
    expect(one.rising).toEqual(["kubernetes"]);
    const fillers = "Python, SQL, Java, Go, Docker, AWS, Terraform, React, Linux, Git";
    const many11 = compareWindows(skillWindow([...many(30, `Kubernetes, ${fillers}`), ...many(10, fillers)]), skillWindow([...many(20, `Kubernetes, ${fillers}`), ...many(20, fillers)]));
    expect(many11.rising).toEqual([]);
    expect(many11.notes.join(" ")).toMatch(/11 skills tested/);
    const few = compareWindows(skillWindow([...many(36, "Rust"), ...many(4, "Elixir")]), skillWindow(many(40, "Rust")));
    expect(few.rising).toEqual([]); // elixir 0 -> 4: not tested
  });

  it("news relevance: items must name their topic's distinctive words (GitHub topic hits are exempt)", () => {
    const item = (title: string, source = "arxiv", topic = "machine learning engineer") => ({ title, url: title, source, date: null, topic });
    expect(relevantNews([item("Dark matter halos in dwarf galaxies"), item("Scaling machine learning pipelines in production"),
      item("Show HN: my weekend app", "hn", "kubernetes"), item("Kubernetes 1.32 released", "hn", "kubernetes"), item("acme/tool", "github", "kubernetes")]).map((x) => x.title))
      .toEqual(["Scaling machine learning pipelines in production", "Kubernetes 1.32 released", "acme/tool"]);
  });

  it("a tiny shift is not called rising; skills under MIN_POSTINGS are not listed", () => {
    const t = compareWindows(skillWindow([...many(21, "Python"), ...many(2, "Rust")]), skillWindow([...many(22, "Python"), ...many(1, "Rust")]));
    expect(t.rising).toEqual([]);
    expect(t.skills.map((s) => s.skill)).toEqual(["python"]);
  });
});

describe("roadmap: properties over every family x level x region", () => {
  const today = new Date("2026-12-09T00:00:00Z");
  const all = ROLE_FAMILIES.flatMap((f) => CAREER_LEVELS.flatMap((l) => REGIONS.map((r) => getBlueprint(f, l, r))));

  it("every blueprint yields a sane plan", () => {
    for (const blueprint of all) {
      const label = `${blueprint.roleFamily}/${blueprint.level}/${blueprint.region}`;
      const p = buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 8, today });
      expect(p.weeks.length, label).toBeGreaterThanOrEqual(2);
      expect(p.weeks.map((w) => w.n)).toEqual(p.weeks.map((_, i) => i + 1));
      for (const w of p.weeks) expect(w.focus && w.milestone && w.practice.length && w.apply.length, `${label} week ${w.n}`).toBeTruthy();
      // every prep topic of the blueprint is learned exactly once, before the final week
      const learned = p.weeks.flatMap((w) => w.learn);
      expect(new Set(learned).size, label).toBe(learned.length);
      for (const r of blueprint.rounds) for (const t of r.prepTopics) expect(learned, label).toContain(t);
      expect(p.weeks.at(-1)!.learn, label).toEqual([]);
      expect(p.weeks.at(-1)!.practice.join(" "), label).toMatch(/\/mock/);
      expect(p.weeks.some((w) => /application/.test(w.apply.join(" "))), label).toBe(true);
      expect(Date.parse(p.targetDate)).toBe(today.getTime() + p.weeks.length * 7 * 86_400_000);
    }
  });

  it("more weekly hours never means more weeks", () => {
    for (const blueprint of all) {
      let prev = Infinity;
      for (const h of [2, 4, 6, 8, 12, 20, 40]) {
        const n = buildRoadmap({ blueprint, weakTopics: ["Recursion"], gaps: ["kubernetes"], weeklyHours: h, today }).weeks.length;
        expect(n).toBeLessThanOrEqual(prev);
        prev = n;
      }
      expect(buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 3, today }).weeks.length)
        .toBeGreaterThan(buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 30, today }).weeks.length);
    }
  });

  it("gaps and weak topics appear in learn; weak topics first; weeks/targetDate fix the length", () => {
    const blueprint = getBlueprint("software", "mid", "global");
    const p = buildRoadmap({ blueprint, weakTopics: ["Recursion"], gaps: ["kubernetes", "terraform"], weeklyHours: 6, today });
    const learned = p.weeks.flatMap((w) => w.learn);
    expect(learned.slice(0, 3)).toEqual(["Tell me about yourself", "Why this company", "Recursion"]); // screen prep, then weakest
    expect(learned).toEqual(expect.arrayContaining(["kubernetes", "terraform"]));
    expect(p.weeks[0].focus).toMatch(/Recruiter screen/);
    expect(buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 6, weeks: 4, today }).weeks).toHaveLength(4);
    const dated = buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 2, targetDate: "2027-01-06", today });
    expect(dated.weeks).toHaveLength(4);
    expect(dated.targetDate).toBe("2027-01-06");
    expect(dated.assumptions.join(" ")).toMatch(/needs about \d+ h\/week/);
  });

  it("applications start a third in, ramp up, then add follow-ups; practice links to features", () => {
    const p = buildRoadmap({ blueprint: getBlueprint("software", "senior", "india"), weakTopics: [], gaps: [], weeklyHours: 8, weeks: 9, goalId: "g1", today });
    expect(p.weeks[1].apply.join(" ")).not.toMatch(/application/);
    expect(p.weeks[2].apply[0]).toMatch(/^1 quality application/);
    expect(p.weeks[3].apply[0]).toMatch(/^2 quality applications/);
    expect(p.weeks[3].apply.join(" ")).toMatch(/Follow up/);
    expect(p.weeks.flatMap((w) => w.practice).join(" ")).toMatch(/\/goals\/g1\/test.*|\/stories|\/mock/);
    expect(p.weeks.at(-1)!.milestone).toMatch(/Interview-ready: \d+\+ mocks done, \d+ applications sent/);
  });

  it("recruiter-screen prep is done before the first application week, for every blueprint and length", () => {
    for (const blueprint of all) for (const weeks of [2, 3, 6, 12]) {
      const p = buildRoadmap({ blueprint, weakTopics: ["A", "B", "C", "D", "E"], gaps: [], weeklyHours: 4, weeks, today });
      const firstApply = p.weeks.findIndex((w) => /application/.test(w.apply.join(" ")));
      const screen = blueprint.rounds.find((r) => r.id === "screen")?.prepTopics ?? [];
      for (const t of screen) expect(p.weeks.findIndex((w) => w.learn.includes(t)), `${blueprint.roleFamily}/${blueprint.level} ${weeks}w ${t}`).toBeLessThan(firstApply);
    }
  });

  it("target dates: today is not passed, past is, > 52 weeks is capped, ?weeks keeps the user's date", () => {
    const blueprint = getBlueprint("software", "mid", "global");
    const plan = (o: { targetDate?: string; weeks?: number }) => buildRoadmap({ blueprint, weakTopics: [], gaps: [], weeklyHours: 8, today: new Date("2026-12-09T18:30:00Z"), ...o });
    const now = plan({ targetDate: "2026-12-09" });
    expect(now.weeks).toHaveLength(1);
    expect(now.targetDate).toBe("2026-12-09");
    expect(now.assumptions.join(" ")).not.toMatch(/passed/);
    expect(plan({ targetDate: "2026-12-08" }).assumptions.join(" ")).toMatch(/has passed/);
    const far = plan({ targetDate: "2028-06-01" });
    expect(far.weeks).toHaveLength(52);
    expect(far.targetDate).toBe("2027-12-08");
    expect(far.assumptions.join(" ")).toMatch(/more than a year away: this plan covers the first 52 weeks/);
    const both = plan({ targetDate: "2027-03-15", weeks: 12 });
    expect(both.weeks).toHaveLength(12);
    expect(both.targetDate).toBe("2027-03-15");
    expect(both.assumptions.join(" ")).toMatch(/Planned 12 weeks as asked; your target date stays 2027-03-15/);
  });

  it("the profile only takes calendar dates as a target", () => {
    const base = { roleFamily: "software", roleTitle: "", level: "mid", region: "global", yearsExperience: null, targetCompanies: [] };
    const ok = (targetDate: string) => ProfileSchema.safeParse({ ...base, targetDate }).success;
    expect([ok("2027-02-28"), ok("2028-02-29"), ok("2027-02-29"), ok("2026-02-31"), ok("2026-13-01")]).toEqual([true, true, false, false, false]);
  });

  it("copy is pluralized: 1 application, 1 topic", () => {
    const p = buildRoadmap({ blueprint: getBlueprint("software", "senior", "india"), weakTopics: [], gaps: [], weeklyHours: 2, weeks: 6, today });
    const text = p.weeks.flatMap((w) => [...w.apply, w.milestone]).join(" ");
    expect(text).toMatch(/\b1 quality application:/);
    expect(text).not.toMatch(/\b1 (applications|topics)\b/);
  });
});
