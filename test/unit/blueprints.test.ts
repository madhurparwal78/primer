import { describe, it, expect } from "vitest";
import { blueprintPlanText, CAREER_LEVELS, getBlueprint, inferProfile, prepTopics, REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import { ProfileSchema } from "@/lib/profile";
import { CATEGORIES } from "@/lib/interview";

describe("interview blueprints", () => {
  it("every role family x level x region resolves with >= 3 well-formed rounds", () => {
    for (const f of ROLE_FAMILIES) for (const l of CAREER_LEVELS) for (const r of REGIONS) {
      const b = getBlueprint(f, l, r);
      expect(b).toMatchObject({ roleFamily: f, level: l, region: r });
      expect(b.rounds.length, `${f}/${l}/${r}`).toBeGreaterThanOrEqual(3);
      expect(new Set(b.rounds.map((x) => x.id)).size, `${f}/${l}/${r} ids unique`).toBe(b.rounds.length);
      for (const x of b.rounds) {
        expect(x.name && x.what).toBeTruthy();
        expect(x.scoredOn.length).toBeGreaterThan(0);
        expect(x.prepTopics.length).toBeGreaterThan(0);
        expect(x.questionTypes.every((t) => CATEGORIES.includes(t))).toBe(true);
        expect(x.weight).toBeGreaterThanOrEqual(1);
        expect(x.weight).toBeLessThanOrEqual(3);
      }
      expect(b.notes.length).toBeGreaterThan(0);
      expect(prepTopics(b).length).toBeGreaterThan(0);
    }
  });

  it("level and region shape the rounds", () => {
    const ids = (f: Parameters<typeof getBlueprint>[0], l: Parameters<typeof getBlueprint>[1], r: Parameters<typeof getBlueprint>[2]) => getBlueprint(f, l, r).rounds.map((x) => x.id);
    expect(ids("software", "fresher", "india")).toEqual(["aptitude", "coding", "technical", "hr"]);
    expect(getBlueprint("software", "fresher", "india").rounds[0].prepTopics).toEqual(["Quantitative aptitude", "Logical reasoning", "Verbal ability"]);
    expect(getBlueprint("software", "fresher", "india").rounds[2].prepTopics).toEqual(expect.arrayContaining(["OOP", "DBMS and SQL", "Operating systems", "Computer networks"]));
    expect(ids("software", "fresher", "global")).not.toContain("aptitude");
    expect(ids("software", "mid", "global")).toEqual(expect.arrayContaining(["coding", "system_design", "behavioral"]));
    expect(ids("software", "staff", "global")).toEqual(expect.arrayContaining(["system_design", "tech_leadership"]));
    expect(ids("software", "manager", "global")).toEqual(expect.arrayContaining(["people", "execution", "behavioral"]));
    expect(ids("product", "senior", "global")).toEqual(expect.arrayContaining(["product_sense", "execution", "strategy", "behavioral"]));
    expect(ids("sales", "mid", "india")).toEqual(expect.arrayContaining(["discovery", "objections", "roleplay", "pipeline"]));
    expect(ids("design", "mid", "global")).toEqual(expect.arrayContaining(["portfolio", "exercise", "collaboration"]));
    expect(ids("operations", "fresher", "india")).toContain("aptitude");
    // Senior behavioral rounds weigh as much as coding; prep topics put the heaviest rounds first.
    const senior = getBlueprint("software", "senior", "global");
    expect(senior.rounds.find((x) => x.id === "behavioral")!.weight).toBe(3);
    expect(prepTopics(senior, 20).indexOf("Tell me about yourself")).toBeGreaterThan(prepTopics(senior, 20).indexOf("Trees and graphs"));
  });

  it("plan text lists rounds most important first with their prep topics", () => {
    const t = blueprintPlanText(getBlueprint("software", "fresher", "india"));
    expect(t.indexOf("Coding interview")).toBeLessThan(t.indexOf("Online aptitude test"));
    expect(t).toContain("Quantitative aptitude");
    expect(t).toMatch(/interview-first/);
  });

  it("inferProfile reads the job title, level words and India locations", () => {
    expect(inferProfile("Senior Backend Engineer\nGo, Kafka", "intermediate")).toEqual({ roleFamily: "software", level: "senior", region: "global" });
    expect(inferProfile("Graduate Engineer Trainee\nLocation: Bengaluru", "beginner")).toEqual({ roleFamily: "software", level: "fresher", region: "india" });
    expect(inferProfile("Product Manager, Payments", "intermediate").roleFamily).toBe("product");
    expect(inferProfile("Account Executive\nQuota carrying", "advanced")).toEqual({ roleFamily: "sales", level: "senior", region: "global" });
    expect(inferProfile("Florist", "intermediate").roleFamily).toBe("other");
  });

  it("profile schema", () => {
    const p = { roleFamily: "data", roleTitle: "Data Analyst", level: "mid", region: "india", yearsExperience: 3, targetCompanies: ["Flipkart"] };
    expect(ProfileSchema.safeParse(p).success).toBe(true);
    expect(ProfileSchema.safeParse({ ...p, yearsExperience: null }).success).toBe(true);
    expect(ProfileSchema.safeParse({ ...p, level: "junior" }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...p, roleFamily: "law" }).success).toBe(false);
    expect(ProfileSchema.safeParse({ ...p, yearsExperience: -1 }).success).toBe(false);
  });
});
