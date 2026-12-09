import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  buildRewrite, consistency, limits, mergeLeftovers, parseLinkedInExport, parsePastedProfile, platformChecks, emptyProfile, type RewriteInput,
} from "@/lib/platform-profiles";
import { PLATFORM_IDS, PLATFORMS, rankPlatforms, relevance, type Check } from "@/lib/platforms";
import { REGIONS, ROLE_FAMILIES } from "@/lib/blueprints";
import type { PlatformProfile, Resume } from "@/lib/types";

const exportText = readFileSync(new URL("../fixtures/linkedin-export.txt", import.meta.url), "utf8");
const resume: Resume = {
  name: "Asha Rao", headline: "Senior Backend Engineer", email: "asha@example.com", phone: "", location: "Bengaluru",
  links: [], summary: "Backend engineer for payments and logistics.",
  experience: [
    { company: "Parcelly", title: "Senior Backend Engineer", location: "", start: "Apr 2023", end: "Present",
      bullets: ["Led the move of order events to Kafka, cutting checkout p99 latency from 900 ms to 250 ms", "Mentored 4 engineers on Go service design"] },
    { company: "Parcelly", title: "Backend Engineer", location: "", start: "Nov 2021", end: "Mar 2023", bullets: ["Built REST APIs in Go for parcel booking used by 300 merchants"] },
    { company: "Swiggy Pvt Ltd", title: "Software Engineer", location: "", start: "Jul 2019", end: "Jun 2021", bullets: ["Wrote PostgreSQL reporting queries"] },
    { company: "Acme Labs", title: "Intern", location: "", start: "Jan 2019", end: "Jun 2019", bullets: [] },
  ],
  education: [], skills: ["Go", "Kafka", "PostgreSQL", "Docker", "Redis"], projects: [],
};
const NOW = new Date("2026-12-09T00:00:00Z");

describe("LinkedIn 'Save to PDF' parser", () => {
  const { profile: p, warnings, leftovers } = parseLinkedInExport(exportText);
  it("reads the header block, sidebar and summary", () => {
    expect(p.extras.name).toBe("Asha Rao");
    expect(p.headline).toBe("Senior Backend Engineer at Parcelly | Go, Kafka, PostgreSQL | Payments and logistics platforms");
    expect(p.location).toBe("Bengaluru, Karnataka, India");
    expect(p.skills).toEqual(["Go", "Apache Kafka", "PostgreSQL"]);
    expect(p.extras.customUrl).toBe("https://www.linkedin.com/in/asha-rao-be");
    expect(p.extras.languages).toMatch(/English/);
    expect(p.extras.certifications).toMatch(/AWS Certified/);
    expect(p.about).toMatch(/^Backend engineer building/);
    expect(leftovers).toEqual([]);
    expect(warnings.join(" ")).toMatch(/top skills/);
  });
  it("splits grouped roles and strips page footers", () => {
    expect(p.experience.map((e) => [e.company, e.title, e.dates.replace(/ \(.*/, "")])).toEqual([
      ["Parcelly", "Senior Backend Engineer", "April 2023 - Present"],
      ["Parcelly", "Backend Engineer", "November 2021 - March 2023"],
      ["Swiggy", "Software Engineer", "July 2019 - October 2021"],
    ]);
    expect(p.experience[0].description).toBe("Led the move of order events to Kafka, cutting checkout p99 latency from 900 ms to 250 ms.\nMentored 4 engineers on Go service design.");
    expect(p.experience[1].description).toBe("Built REST APIs in Go for parcel booking used by 300 merchants.");
    expect(JSON.stringify(p)).not.toMatch(/Page \d of/);
    expect(p.experience[2].description).toBe("Wrote PostgreSQL reporting queries for city operations teams.");
  });
  it("uses the resume's name to find the header when given", () => {
    expect(parseLinkedInExport(exportText, "asha rao").profile.extras.name).toBe("Asha Rao");
  });
});

describe("pasted Naukri text", () => {
  const text = "Resume Headline: Backend Engineer | 5 yrs | Go, Kafka, PostgreSQL, Microservices, AWS for logistics\nKey Skills\nGo, Kafka\nPostgreSQL\nCurrent CTC: 18 LPA\nExpected CTC: 26 LPA\nNotice Period: 30 Days\nPreferred Locations: Bengaluru, Pune\nSomething else entirely";
  it("reads labelled fields; unknown lines are leftovers", () => {
    const { profile: p, leftovers } = parsePastedProfile(text, "naukri");
    expect(p.headline).toMatch(/^Backend Engineer \| 5 yrs/);
    expect(p.skills).toEqual(["Go", "Kafka", "PostgreSQL"]);
    expect(p.extras).toMatchObject({ currentCtc: "18 LPA", expectedCtc: "26 LPA", noticePeriod: "30 Days", preferredLocations: "Bengaluru, Pune" });
    expect(leftovers).toEqual(["Something else entirely"]);
  });
  it("model leftovers: only empty fields, only words from the text", () => {
    const base = emptyProfile("indeed");
    const { profile, dropped } = mergeLeftovers(base, { headline: "Data Analyst", experience: [{ title: "Staff Engineer", company: "Initech" }], skills: ["SQL", "Kubernetes"] }, "Data Analyst\nSQL\nTableau");
    expect(profile.headline).toBe("Data Analyst");
    expect(profile.experience).toEqual([]);
    expect(profile.skills).toEqual(["SQL"]);
    expect(dropped).toBe(3);
  });
});

describe("checks", () => {
  const linkedin = (over: Partial<PlatformProfile> = {}): PlatformProfile => ({ ...parseLinkedInExport(exportText).profile, updatedAt: NOW.toISOString(), ...over });
  const job = "Senior Backend Engineer at Zepto\nRequirements:\n- Go, Kafka and PostgreSQL\n- Redis caching\n- Docker\n";

  it("scores, cites rules, and maps recruiter search terms to where they appear", () => {
    const c = platformChecks(linkedin(), { resume, jobText: job, roleTitle: "Senior Backend Engineer", now: NOW });
    expect(c.score).toBeGreaterThan(0);
    expect(c.score).toBeLessThanOrEqual(100);
    for (const i of c.items) expect(i.why).toMatch(/^(LI|NK|IN|X)-[A-Z-]+/);
    const kw = Object.fromEntries(c.searchKeywords.map((k) => [k.term, k]));
    expect(kw["senior backend engineer"].where).toEqual(expect.arrayContaining(["headline", "experience"]));
    expect(kw.redis.inProfile).toBe(false);
    // Redis/Docker are on the resume but not the profile → skills warn names them.
    const skills = c.items.find((i) => i.id === "skills")!;
    expect([skills.status, skills.fix]).toEqual(["warn", expect.stringMatching(/redis/i)]);
    expect(c.items.find((i) => i.id === "open_to_work")!.status).toBe("warn");
  });

  it("limits: LinkedIn headline > 220 and about > 2600 fail; Naukri headline < 50 fails", () => {
    const c = platformChecks(linkedin({ headline: "x".repeat(221), about: "y ".repeat(1400) }), { resume: null, now: NOW });
    expect(c.items.find((i) => i.id === "headline")!.status).toBe("fail");
    expect(c.items.find((i) => i.id === "about")!.status).toBe("fail");
    expect(platformChecks(linkedin({ headline: "x".repeat(220) }), { resume: null, now: NOW }).items.find((i) => i.id === "headline")!.status).toBe("pass");
    const nk = platformChecks({ ...emptyProfile("naukri"), headline: "Backend Engineer", updatedAt: "2026-11-01T00:00:00Z" }, { resume: null, now: NOW });
    expect(nk.items.find((i) => i.id === "headline")!.status).toBe("fail");
    expect(nk.items.find((i) => i.id === "notice")!.status).toBe("fail");
    expect(nk.items.find((i) => i.id === "fresh")!.status).toBe("warn");
    expect(nk.items.find((i) => i.id === "ctc")!.status).toBe("warn");
  });

  it("Indeed: searchable unknown warns, 'no' fails", () => {
    const base = { ...emptyProfile("indeed"), updatedAt: NOW.toISOString() };
    expect(platformChecks(base, { resume: null }).items.find((i) => i.id === "searchable")!.status).toBe("warn");
    expect(platformChecks({ ...base, extras: { searchable: "no" } }, { resume: null }).items.find((i) => i.id === "searchable")!.status).toBe("fail");
  });

  it("consistency: dates, missing companies, suffix-insensitive company match", () => {
    const issues = consistency(linkedin(), resume, NOW);
    expect(issues).toContainEqual(expect.objectContaining({ field: "dates", profile: expect.stringMatching(/^July 2019 - October 2021/) }));
    expect(issues).toContainEqual(expect.objectContaining({ field: "company", resume: "Acme Labs", profile: "" }));
    expect(issues.filter((x) => x.field === "title")).toEqual([]);
    expect(issues.some((x) => /Parcelly/.test(x.issue))).toBe(false);
  });
});

describe("rewrite guard", () => {
  const profile = { ...parseLinkedInExport(exportText).profile, updatedAt: NOW.toISOString() };
  const input = (platform: RewriteInput["platform"]): RewriteInput => ({ platform, profile: { ...profile, platform }, resume, jobText: "Senior Backend Engineer\nGo, Kafka, Kubernetes, Redis", roleTitle: "Senior Backend Engineer" });
  const out = {
    headlines: ["Senior Backend Engineer | Go, Kafka", "Senior Backend Engineer | Kubernetes at Google", "x".repeat(300)],
    about: "I'm a backend engineer who works with Go. I increased revenue 300% at Google. Let's connect.",
    experience: [{ index: 0, after: "Led the move of order events to Kafka. Also led 40 engineers at Netflix." }, { index: 9, after: "nope" }],
    skillsAdd: ["Kubernetes", "Redis"], skillsOrder: ["PostgreSQL", "Made Up"],
  };
  it("drops fabricated names/numbers/skills, keeps limits, always 3 headlines, adds a real metric", () => {
    const { result, dropped } = buildRewrite(input("linkedin"), out);
    expect(result.headlines).toHaveLength(3);
    expect(result.headlines[0]).toBe("Senior Backend Engineer | Go, Kafka");
    for (const h of result.headlines) expect(h.length).toBeLessThanOrEqual(limits("linkedin").headline);
    expect(JSON.stringify(result)).not.toMatch(/Google|Netflix|300%|Kubernetes|Made Up/);
    expect(result.about).toMatch(/900 ms to 250 ms/); // proof from the resume, verbatim
    expect(result.about.length).toBeLessThanOrEqual(2600);
    expect(result.experience).toEqual([{ index: 0, before: profile.experience[0].description, after: "Led the move of order events to Kafka." }]);
    expect(result.skills.add).toEqual(expect.arrayContaining(["Redis", "Docker"]));
    expect(result.skills.reorder[0]).toBe("PostgreSQL");
    expect(dropped).toBeGreaterThanOrEqual(5);
  });
  it("every platform: headlines, about and roles within its limits, nothing fabricated", () => {
    for (const id of PLATFORM_IDS) {
      const L = limits(id);
      const { result } = buildRewrite(input(id), out);
      expect(result.headlines.length, id).toBeGreaterThan(0);
      for (const h of result.headlines) expect([id, h.length >= L.headlineMin && h.length <= L.headline]).toEqual([id, true]);
      expect(result.about.length, id).toBeLessThanOrEqual(L.about);
      for (const e of result.experience) expect(e.after.length).toBeLessThanOrEqual(L.role);
      expect(result.skills.add.length, id).toBeLessThanOrEqual(Math.max(0, L.skills - profile.skills.length));
      expect(JSON.stringify(result), id).not.toMatch(/Google|Netflix|300%|Kubernetes|Made Up|Communication/);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Registry-driven properties: hold for every platform entry, present and future.

const docs = readFileSync(new URL("../../docs/PLATFORM-PROFILES.md", import.meta.url), "utf8");
const VARS = new Set(["n", "len", "count", "over", "role", "terms", "missing", "first"]);
const fullProfile = (id: (typeof PLATFORM_IDS)[number]): PlatformProfile => {
  const p = emptyProfile(id);
  for (const f of PLATFORMS[id].fields) if (!["headline", "about", "experience", "skills", "location", "openToWork"].includes(f.key)) p.extras[f.key] = "yes";
  return { ...p, updatedAt: NOW.toISOString(), openToWork: true, location: "Bengaluru, India",
    headline: "Senior Backend Engineer | Go, Kafka, PostgreSQL, Docker, Redis",
    about: "Senior Backend Engineer building Go and Kafka services: cut checkout p99 latency from 900 ms to 250 ms.",
    skills: resume.skills,
    experience: resume.experience.map((e) => ({ title: e.title, company: e.company, dates: `${e.start} - ${e.end || "Present"}`, description: e.bullets.join(". ") || "Backend work." })) };
};

describe("platform registry", () => {
  it("entries are well-formed: fields, rules, limits, sources, templates", () => {
    expect(PLATFORM_IDS).toEqual(expect.arrayContaining(["linkedin", "naukri", "indeed"]));
    for (const id of PLATFORM_IDS) {
      const d = PLATFORMS[id];
      const keys = d.fields.map((f) => f.key);
      expect(new Set(keys).size, id).toBe(keys.length);
      expect(d.fields.find((f) => f.key === "headline")?.maxLen, `${id} headline`).toBeGreaterThan(0);
      expect(d.regions.length && Object.keys(d.roleFamilies).length && d.whyItMatters && d.import.includes("text"), id).toBeTruthy();
      for (const r of d.rules) {
        const where = `${id} ${r.id}`;
        expect(r.id, where).toMatch(/^[A-Z]{1,3}-[A-Z-]+$/);
        expect(docs, `${where} documented`).toContain(r.id);
        expect(r.source, where).toMatch(/^https:\/\/|^docs\//);
        for (const f of [r.field ?? []].flat()) expect(keys, where).toContain(f);
        for (const c of [r.check, r.when].filter((x): x is Check => !!x)) {
          const spec = d.fields.find((f) => f.key === [r.field].flat()[0]);
          if (c.type === "maxLen" && c.n === undefined) expect(spec?.maxLen, where).toBeGreaterThan(0);
          if (c.type === "minLen" && c.n === undefined) expect(spec?.minLen, where).toBeGreaterThan(0);
          if (c.type === "count" && c.min === undefined && c.max === undefined) expect(spec?.maxItems, where).toBeGreaterThan(0);
          if (c.type === "matches") expect(() => new RegExp(c.pattern)).not.toThrow();
        }
        for (const [, v] of `${r.why} ${r.fix}`.matchAll(/\{(\w+)\}/g)) expect(VARS, where).toContain(v);
      }
    }
  });

  it("checks run from the entry: every item cites a rule, empty profiles fail, complete ones don't", () => {
    for (const id of PLATFORM_IDS) {
      const ids = new Set(PLATFORMS[id].rules.map((r) => r.id));
      const empty = platformChecks({ ...emptyProfile(id), updatedAt: NOW.toISOString() }, { resume, now: NOW });
      const full = platformChecks(fullProfile(id), { resume, jobText: "Senior Backend Engineer\nGo, Kafka, PostgreSQL", roleTitle: "Senior Backend Engineer", now: NOW });
      for (const c of [empty, full]) {
        expect(c.score, id).toBeGreaterThanOrEqual(0);
        expect(c.score, id).toBeLessThanOrEqual(100);
        for (const i of c.items) {
          expect(ids, `${id} ${i.why}`).toContain(i.why.split(":")[0]);
          expect(`${i.why} ${i.fix}`, id).not.toMatch(/\{\w+\}/);
          expect(i.status === "pass" ? i.fix === "" : i.fix !== "", `${id} ${i.id}`).toBe(true);
        }
      }
      expect(empty.items.some((i) => i.status !== "pass"), id).toBe(true);
      expect(full.items.filter((i) => i.status === "fail"), id).toEqual([]);
      expect(full.score, id).toBeGreaterThan(empty.score);
    }
  });

  it("over-limit text fails wherever the entry declares a limit", () => {
    for (const id of PLATFORM_IDS) {
      for (const key of ["headline", "about"] as const) {
        const max = PLATFORMS[id].fields.find((f) => f.key === key)?.maxLen;
        const hasRule = PLATFORMS[id].rules.some((r) => r.field === key && r.check.type === "maxLen");
        if (!max || !hasRule) continue;
        const c = platformChecks({ ...fullProfile(id), [key]: "x ".repeat(max) }, { resume: null, now: NOW });
        expect(c.items.find((i) => i.id === key)?.status, `${id} ${key}`).toBe("fail");
      }
    }
  });

  it("pasted text: every declared extra field is read by its label", () => {
    for (const id of PLATFORM_IDS) {
      const extras = PLATFORMS[id].fields.filter((f) => !["headline", "about", "experience", "skills", "location", "openToWork"].includes(f.key));
      const { profile } = parsePastedProfile(extras.map((f, k) => `${f.label}: value ${k}`).join("\n"), id);
      for (const [k, f] of extras.entries()) expect(profile.extras[f.key], `${id} ${f.key}`).toBe(`value ${k}`);
    }
  });

  it("relevance: region mismatch is optional, ranking is core → useful → optional", () => {
    const order = { core: 0, useful: 1, optional: 2 };
    for (const fam of [...ROLE_FAMILIES, null]) for (const reg of [...REGIONS, null]) {
      const ranked = rankPlatforms({ roleFamily: fam, region: reg });
      expect(ranked.map((p) => p.id).sort()).toEqual([...PLATFORM_IDS].sort());
      for (let k = 1; k < ranked.length; k++) expect(order[ranked[k - 1].relevance]).toBeLessThanOrEqual(order[ranked[k].relevance]);
      for (const p of ranked) if (reg && !PLATFORMS[p.id].regions.includes(reg)) expect(p.relevance).toBe("optional");
    }
    expect(relevance(PLATFORMS.naukri, { roleFamily: "software", region: "india" })).toBe("core");
    expect(relevance(PLATFORMS.naukri, { roleFamily: "software", region: "global" })).toBe("optional");
    expect(relevance(PLATFORMS.github, { roleFamily: "software", region: "global" })).toBe("core");
    expect(relevance(PLATFORMS.dribbble, { roleFamily: "sales", region: "india" })).toBe("optional");
    expect(rankPlatforms({ roleFamily: "data", region: "india" })[0].relevance).toBe("core");
  });
});
