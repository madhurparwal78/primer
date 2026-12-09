import { describe, it, expect, vi, afterEach } from "vitest";
import { aggregate, buildRubric, CreateBody, pickQuestions, questionCount, scorePrompt, topicQuestion, totalOf, dimensionsOf, OFF_TOPIC_MAX } from "@/lib/mock";
import { buildDrafts, ASK_DECISION, ASK_HARD } from "@/lib/stories";
import { buildBrief, companyHost, isRecent, NEGATIVE, thinNotice } from "@/lib/brief";
import { groundDraft, splitSkills } from "@/lib/resume-import";
import { recruiterSearchMatch, resumeChecks } from "@/lib/resume-checks";
import { mockStats } from "@/lib/dashboard";
import { fetchSearxng, resetSearxngBreaker } from "@/lib/connectors/searxng";
import { RESUME } from "./resume.test";
import type { Resume, Rubric } from "@/lib/types";

const rubric = (n: number, extra: Partial<Rubric> = {}): Rubric => {
  const dims = { structure: n, specifics: n, metrics: n, relevance: n, communication: n };
  return { ...dims, total: totalOf(dims), strengths: [], improve: [], betterAnswer: "", ...extra };
};

describe("mock rubric per round", () => {
  it("each round names its own five dimensions; the prompt asks for them plus relevance", () => {
    expect(dimensionsOf("behavioral")).toEqual(["structure", "specifics", "metrics", "relevance", "communication"]);
    expect(dimensionsOf("technical")).toEqual(["correctness", "depth", "tradeoffs", "examples", "communication"]);
    expect(dimensionsOf("system_design")).toEqual(["requirements", "high-level design", "data & storage", "scale & trade-offs", "communication"]);
    for (const r of ["product", "case", "sales", "hr"] as const) expect(dimensionsOf(r)).toHaveLength(5);
    const p = scorePrompt({ roundType: "system_design", question: "Design a URL shortener like bit.ly.", answer: "x", background: "", allowFollowUp: true });
    for (const k of ["requirements", "high_level_design", "data_storage", "scale_tradeoffs", "communication", "relevance"]) expect(p).toContain(k);
    expect(p).toMatch(/do NOT mark it down for not coming from the candidate's own work/);
    expect(scorePrompt({ roundType: "behavioral", question: "q", answer: "a", background: "", allowFollowUp: false })).not.toMatch(/do NOT mark it down/);
  });
  it("a strong system-design answer scores high; its model answer keeps technical terms not in the resume", () => {
    const out = { requirements: 5, high_level_design: 5, data_storage: 4, scale_tradeoffs: 5, communication: 4, relevance: 5,
      betterAnswer: "Start with the write path: hash the URL and store it in Cassandra keyed by the short code. Put Redis in front for hot reads. At Netflix I built this.", followUp: null };
    const r = buildRubric(out, "Acme Engineer Kafka", false, "system_design");
    expect(r.rubric).toMatchObject({ structure: 5, specifics: 5, metrics: 4, relevance: 5, communication: 4, dimensions: dimensionsOf("system_design") });
    expect(r.rubric.total).toBe(90);
    expect(r.rubric.betterAnswer).toMatch(/Cassandra.*Redis/);
    expect(r.rubric.betterAnswer).not.toMatch(/Netflix/); // first-person claims stay grounded
  });
  it("relevance gates the total: an off-topic answer cannot score above 40", () => {
    const out = { correctness: 5, depth: 5, tradeoffs: 5, examples: 5, communication: 5, relevance: 1, improve: ["Be concise"] };
    const r = buildRubric(out, "", false, "technical");
    expect(r.rubric.total).toBeLessThanOrEqual(OFF_TOPIC_MAX);
    expect(r.rubric.offTopic).toBe(true);
    expect(r.rubric.improve[0]).toMatch(/question that was asked/);
    const behavioral = buildRubric({ structure: 5, specifics: 5, metrics: 5, relevance: 2, communication: 5 }, "", false);
    expect(behavioral.rubric.total).toBeLessThanOrEqual(OFF_TOPIC_MAX);
    expect(Math.max(behavioral.rubric.structure, behavioral.rubric.specifics, behavioral.rubric.metrics, behavioral.rubric.communication)).toBeLessThanOrEqual(2);
  });
});

describe("mock questions", () => {
  it("system design uses real prompts, never 'Walk me through' templates; topics keep acronym casing", () => {
    const qs = pickQuestions("system_design", 3, [], []);
    expect(qs.map((x) => x.question)).toEqual(["Design a URL shortener like bit.ly.", "Design a rate limiter for a public API.", "Design a payment API with idempotent retries."]);
    expect(topicQuestion("OOP")).toMatch(/pillars of OOP/);
    expect(topicQuestion("DBMS and SQL")).toMatch(/normalization/);
    expect(topicQuestion("APIs and data modeling")).toMatch(/REST API/);
    expect(topicQuestion("Product sense frameworks")).toBeNull();
    for (const r of ["technical", "product", "case", "sales", "hr"] as const) {
      expect(pickQuestions(r, 6, [], []).every((x) => !/Walk me through .*with an example from your own work/.test(x.question))).toBe(true);
    }
  });
  it("2-6 questions for system design (default 3), 3-6 otherwise (default 5)", () => {
    expect(CreateBody.safeParse({ roundType: "system_design", questions: 2 }).success).toBe(true);
    expect(CreateBody.safeParse({ roundType: "technical", questions: 2 }).success).toBe(false);
    expect(CreateBody.safeParse({ roundType: "technical", questions: 7 }).success).toBe(false);
    expect(questionCount({ roundType: "system_design" })).toBe(3);
    expect(questionCount({ roundType: "behavioral" })).toBe(5);
  });
});

describe("mock finish summary", () => {
  it("aggregates across turns: dedupes near-duplicates, improvements weighted by low scores, not a copy of Q1", () => {
    const o = aggregate([
      rubric(5, { strengths: ["Clear structure", "Good pacing"], improve: ["Mention the scale numbers"] }),
      rubric(2, { strengths: ["Clear structure."], improve: ["Say what you did yourself", "Add a measurable result"] }),
      rubric(3, { strengths: ["Named the trade-offs"], improve: ["Add a measurable result!"] }),
    ])!;
    expect(o.improve[0]).toBe("Add a measurable result"); // two low-scoring turns
    expect(o.improve).toHaveLength(3);
    expect(new Set(o.improve.map((x) => x.toLowerCase().replace(/\W/g, ""))).size).toBe(3);
    expect(o.improve).toContain("Mention the scale numbers");
    expect(o.strengths.filter((x) => /clear structure/i.test(x))).toHaveLength(1);
    expect(o.strengths).toContain("Named the trade-offs");
  });
});

describe("story drafts with tension", () => {
  it("separate situation/task and ask for what was hard and what was decided; spread competencies; never invent", () => {
    const { drafts } = buildDrafts(RESUME, [{ title: "Ran Kafka", situation: "I worked at Acme.", task: "", action: "Ran Kafka.", result: "", competencies: ["ownership"] }]);
    expect(drafts[0].situation).toBe(`I worked at Acme. ${ASK_HARD}`);
    expect(drafts[0].action).toBe(`Ran Kafka. ${ASK_DECISION}`);
    for (const d of drafts) {
      expect(d.situation).toContain(ASK_HARD);
      expect(d.action).toMatch(/\[what did you decide and why\?\]|because|decid/);
    }
    const mains = drafts.map((d) => d.competencies[0]).filter(Boolean);
    expect(new Set(mains).size).toBe(mains.length);
    const tense = buildDrafts(RESUME, [{ title: "Kafka", situation: "At Acme, Kafka was a problem.", action: "Ran Kafka because of that." }]).drafts[0];
    expect(tense.situation).not.toContain(ASK_HARD);
    expect(tense.action).not.toContain(ASK_DECISION);
  });
});

describe("company brief sources", () => {
  const resume = RESUME;
  it("drops old news, negative and comparison items; finds the company's own site", () => {
    const now = Date.parse("2026-12-09");
    expect(isRecent("2016-05-01", now)).toBe(false);
    expect(isRecent("2025-05-01", now)).toBe(true);
    expect(isRecent(null, now)).toBe(true);
    for (const t of ["Acme vs. Globex: which is better?", "Acme layoffs hit 10%", "Why I left Acme", "Acme sued over patents", "Alternatives to Acme"]) expect(NEGATIVE.test(t)).toBe(true);
    for (const t of ["Acme launches Roadrunner API", "Acme fine-tuning service"]) expect(NEGATIVE.test(t)).toBe(false);
    expect(companyHost("Acme", "https://boards.greenhouse.io/acme/jobs/1", ["https://www.acme.com/", "https://en.wikipedia.org/wiki/Acme"])).toBe("acme.com");
    expect(companyHost("Acme", "https://careers.acme.io/jobs/1")).toBe("careers.acme.io");
    expect(companyHost("Acme", null, ["https://globex.com"])).toBeNull();
  });
  it("thin sources: the brief says so instead of padding; why-us never uses a comparison", () => {
    const sources = [{ n: 1, title: "Acme Corp", url: "https://en.wikipedia.org/wiki/Acme", text: "Acme Corp makes rocket skates." }];
    const { brief } = buildBrief({
      summary: "", whyUs: "Acme is better than Globex compared to Initech. Acme Corp makes rocket skates. I like Python.",
    }, { company: "Acme", role: "Engineer", jobText: "", resume, profile: "", sources, news: [], thin: true });
    expect(brief.company.notice?.startsWith(thinNotice("Acme"))).toBe(true);
    expect(brief.company.notice).toMatch(/Not found in public sources: company overview, products, mission and values, interview process, recent news\./);
    expect(brief.company.summary).toBe(brief.company.notice);
    expect(brief.whyUs).not.toMatch(/Globex|compared/);
    expect(brief.whyUs).toMatch(/rocket skates/);
  });
});

describe("resume import skills", () => {
  it("splits grouped skill lines, strips labels, keeps each skill whole", () => {
    expect(splitSkills(["Backend: Node.js, Express, Redis; PostgreSQL", "Cloud (AWS, GCP)", "Go"]))
      .toEqual(["Node.js", "Express", "Redis", "PostgreSQL", "Cloud (AWS, GCP)", "Go"]);
    const text = "Sam\nSkills\nLanguages: TypeScript, JavaScript, Python, Go, Rust, Kotlin; Frameworks: Node.js, Express, Redis";
    const { resume } = groundDraft({ name: "Sam", skills: ["Languages: TypeScript, JavaScript, Python, Go, Rust, Kotlin; Frameworks: Node.js, Express, Redis"] }, text);
    expect(resume.skills).toEqual(["TypeScript", "JavaScript", "Python", "Go", "Rust", "Kotlin", "Node.js", "Express", "Redis"]);
  });
});

describe("resume checks fixes", () => {
  const NOW = new Date("2026-12-01T00:00:00Z");
  const student: Resume = {
    ...RESUME, phone: "", location: "Pune", summary: "Authorized to work in India.",
    experience: [
      { company: "Acme", title: "Intern", location: "", start: "May 2023", end: "Jul 2023", bullets: ["Ran Kafka"] },
      { company: "Initech", title: "Intern", location: "", start: "May 2025", end: "Jul 2025", bullets: ["Built APIs"] },
    ],
    education: [{ school: "IIT", degree: "BTech", start: "2023", end: "2027", details: "" }],
  };
  it("no gap knock-outs for a current student (ongoing education) or for freshers", () => {
    const mid = resumeChecks(student, { level: "mid", region: "india", now: NOW }).knockouts;
    expect(mid.some((k) => /gap|No role/.test(k.issue))).toBe(false);
    const noEdu = resumeChecks({ ...student, education: [] }, { level: "mid", region: "india", now: NOW }).knockouts;
    expect(noEdu.some((k) => /gap/.test(k.issue))).toBe(true);
    expect(resumeChecks({ ...student, education: [] }, { level: "fresher", region: "india", now: NOW }).knockouts.some((k) => /gap|No role/.test(k.issue))).toBe(false);
  });
  it("a missing phone is a skim/contact issue, not parse safety", () => {
    const c = resumeChecks(student, { level: "fresher", region: "india", now: NOW });
    expect(c.parseSafety.issues.join(" ")).not.toMatch(/Phone/);
    expect(c.skim.issues.join(" ")).toMatch(/Phone number missing/);
  });
  it("one recruiter search match: checks and apply prep use the same function", () => {
    const job = "Backend Engineer\nRequired: Python, Kafka, Kubernetes, PostgreSQL.";
    expect(resumeChecks(RESUME, { level: "mid", region: "global", jobText: job, now: NOW }).searchMatch).toEqual(recruiterSearchMatch(RESUME, job));
  });
});

describe("dashboard mock stats", () => {
  it("count all, last finished total, trend oldest first", () => {
    expect(mockStats([null, 70, 55, 40])).toEqual({ count: 4, lastTotal: 70, trend: [40, 55, 70], change: 30 });
    expect(mockStats([])).toEqual({ count: 0, lastTotal: null, trend: [], change: null });
  });
});

describe("searxng circuit breaker", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetSearxngBreaker(); process.env.SEARXNG_URL = ""; });
  it("unreachable: one warning, then skipped for 10 minutes", async () => {
    process.env.SEARXNG_URL = "http://localhost:1";
    const fetchMock = vi.fn().mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    vi.stubGlobal("fetch", fetchMock);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await fetchSearxng("a")).toEqual([]);
    expect(await fetchSearxng("b")).toEqual([]);
    expect(await fetchSearxng("c")).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/ECONNREFUSED.*10 minutes/);
    warn.mockRestore();
  });
});
