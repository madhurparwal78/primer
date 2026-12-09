import { describe, it, expect } from "vitest";
import { resumeAllText, resumeText } from "@/lib/resume";
import { applyTailor, buildTailorResult } from "@/lib/tailor";
import { finalizeQuestions, groundOutline, normalizeQuestions, requiredCategories } from "@/lib/interview";
import { withQuestions } from "@/lib/feed";
import type { FeedCandidate, FeedCard, InterviewQuestion } from "@/lib/types";
import { RESUME } from "./resume.test";
import { introducedTerms } from "@/lib/grounding";

export const JOB = "Senior Backend Engineer\nWe build distributed systems in Python with Kafka and machine learning.\n" +
  "Required: Kubernetes, PostgreSQL, Go, Python.\nNice to have: Rust.";

describe("fabrication guard", () => {
  const ref = resumeAllText(RESUME);
  it("flags new numbers, new capitalized names and new job tools; allows rewording", () => {
    expect(introducedTerms("Shipped machine learning features, cutting latency 40% with Kubernetes", ref, ["kubernetes"])).toEqual(["40", "Kubernetes"]);
    expect(introducedTerms("Shipped features at Google", ref)).toEqual(["Google"]);
    expect(introducedTerms("Built pipelines on kubernetes", ref, ["kubernetes"])).toEqual(["kubernetes"]);
    expect(introducedTerms("Delivered machine learning features in Python at Acme since 2020", ref, ["kubernetes"])).toEqual([]);
  });
});

describe("tailoring result", () => {
  const out = {
    summaryLines: ["Engineer at Acme since 2020", "Builds data pipelines with Python and PostgreSQL", "Runs Kafka for machine learning features"],
    bullets: [
      { id: 0, after: "Shipped machine learning features, cutting latency 40% with Kubernetes", reason: "x" },
      { id: 1, after: "Operated Kafka for Python data pipelines", reason: "y" },
      { id: 7, after: "Nonexistent bullet" },
    ],
  };
  const { result, dropped } = buildTailorResult(RESUME, JOB, out);
  it("drops the fabricated rewrite and unknown ids, keeps grounded ones", () => {
    expect(dropped).toBe(1);
    expect(result.bullets.map((b) => b.after)).toEqual(["Operated Kafka for Python data pipelines"]);
    expect(result.bullets[0]).toMatchObject({ section: "experience", entry: 0, index: 1, before: "Ran Kafka" });
    expect(result.bullets[0].keywordsAdded).toContain("python");
    expect(result.summary?.after.split("\n")).toHaveLength(3);
  });
  it("gaps = required job keywords not evidenced (nice-to-haves excluded); skillsToAdd evidenced but not in skills", () => {
    expect(result.gaps).toEqual(expect.arrayContaining(["kubernetes", "go"]));
    expect(result.gaps).not.toContain("rust");
    expect(result.missingKeywords).toContain("rust");
    expect(result.skillsToAdd.sort()).toEqual(["kafka", "machine learning", "postgresql"]); // named in the job, in the resume text, not in Skills
    expect(result.skillsToAdd).not.toContain("python");
    expect(result.scoreAfter).toBeGreaterThanOrEqual(result.scoreBefore);
  });
  it("applyTailor returns a copy with only the accepted changes", () => {
    const copy = applyTailor(RESUME, result, [0], false, true);
    expect(copy.experience[0].bullets[1]).toBe("Operated Kafka for Python data pipelines");
    expect(copy.summary).toBe(RESUME.summary);
    expect(copy.skills).toEqual(expect.arrayContaining(["Python", "Kafka"])); // the resume's own spelling
    expect(RESUME.experience[0].bullets[1]).toBe("Ran Kafka");
  });
});

describe("interview questions", () => {
  const resume = resumeText(RESUME);
  const ctx = { topics: [{ name: "Kafka" }, { name: "Interview questions" }], resume, job: JOB, level: "intermediate" as const, sources: [{ title: "Kafka interview bank", url: "https://x.test/k", topic: "Kafka" }, { title: "Helm charts", url: "https://x.test/h", topic: "Helm" }] };
  it("required categories: resume only with a resume, system design for senior/scale roles", () => {
    expect(requiredCategories("intermediate", JOB, resume)).toEqual(["technical", "system_design", "behavioral", "resume", "role"]);
    expect(requiredCategories("intermediate", "Junior web developer role building forms in React and CSS", null)).toEqual(["technical", "behavioral", "role"]);
  });
  it("story outlines keep only resume facts; else 'Prepare a story about'", () => {
    expect(groundOutline(["Situation: Ran Kafka at Acme", "Increased revenue 300% at Google"], resume, "x")).toEqual(["Situation: Ran Kafka at Acme"]);
    expect(groundOutline(["Led 12 engineers"], resume, "Leading a team?")[0]).toMatch(/^Prepare a story about leading a team/);
    expect(groundOutline(["Anything"], null, "Conflict")[0]).toMatch(/^Prepare a story about conflict/);
  });
  it("normalizes categories/topics/sources and drops other categories", () => {
    const d = normalizeQuestions([
      { category: "System Design", question: "Design a Kafka-based event pipeline for scale?" },
      { category: "technical", topic: "kafka", question: "How does Kafka guarantee ordering?", sources: [0, 5, 1] },
      { category: "behavioral", question: "Tell me about a conflict." },
    ], { ...ctx, fallback: "technical", allowed: ["technical", "system_design"] });
    expect(d.map((x) => [x.category, x.topic])).toEqual([["system_design", "System design"], ["technical", "Kafka"]]);
    expect(d[1].sources).toEqual([{ title: "Kafka interview bank", url: "https://x.test/k" }]);
  });
  it("finalize: every required category present, 8-25 questions, deterministic without a model", () => {
    const req = requiredCategories("intermediate", JOB, resume);
    const f = finalizeQuestions([], req, ctx);
    expect(new Set(f.map((x) => x.category))).toEqual(new Set(req));
    expect(f.length).toBeGreaterThanOrEqual(8);
    const story = f.find((x) => x.category === "resume")!.answerOutline.join(" ");
    expect(story).toContain("Builds data pipelines");
    expect(story).not.toContain("Python, SQL, Docker"); // the skills list is not a story
    const many = Array.from({ length: 40 }, (_, i) => ({ ...f[0], question: `Q${i} about Kafka?` }));
    const capped = finalizeQuestions(many, req, ctx);
    expect(capped.length).toBe(25);
    expect(new Set(capped.map((x) => x.category))).toEqual(new Set(req));
  });
});

describe("withQuestions", () => {
  const item = (id: string, topic: string): FeedCard => ({ kind: "item", score: 1, item: { id, topic } as FeedCandidate });
  const qn = (id: string, topic: string) => ({ id, topic } as InterviewQuestion);
  it("places a topic's questions after its block (and its quiz), the rest before session_end", () => {
    const cards: FeedCard[] = [item("a1", "A"), item("a2", "A"), { kind: "quiz", quizId: "q", itemId: "a1", question: "?", choices: [] }, item("b1", "B"), { kind: "session_end", viewed: 3, quizzed: 1 }];
    const out = withQuestions(cards, [qn("x", "A"), qn("y", "Behavioral"), qn("z", "A"), qn("w", "A")]);
    expect(out.map((c) => (c.kind === "item" ? c.item.id : c.kind === "question" ? c.question.id : c.kind))).toEqual(
      ["a1", "a2", "quiz", "x", "z", "b1", "y", "w", "session_end"],
    );
  });
});

describe("skillTerms", () => {
  it("keeps tools named in the job body, drops role words, the title/company lines and plain words", async () => {
    const { skillTerms, keywords } = await import("@/lib/resume");
    const jd = "Backend Engineer (Go, Kubernetes)\nNorthwind Logistics\n\nWe are hiring an engineer to build services in Go.\n- Kubernetes and Docker in production\n" +
      "- Tune queries on PostgreSQL, operate gRPC and AWS\nNice to have: Terraform. Handles tracking events.";
    expect(skillTerms(jd, keywords(jd)).sort()).toEqual(["aws", "docker", "go", "grpc", "kubernetes", "postgresql", "terraform"]);
    expect(skillTerms("all lowercase job about kafka and python stuff", ["kafka", "python"])).toEqual(["kafka", "python"]);
  });
});

describe("tailoring v2", () => {
  const base = { summaryLines: ["Engineer at Acme since 2020", "Builds data pipelines with Python and PostgreSQL", "Runs Kafka for machine learning features"] };
  const run = (out: Parameters<typeof buildTailorResult>[2]) => buildTailorResult(RESUME, JOB, { ...base, ...out });
  it("[add metric] is allowed only on a bullet without a number; invented numbers/variants still rejected", () => {
    const ok = run({ bullets: [{ id: 1, after: "Operated Kafka for Python pipelines, cutting incidents by [add metric]" }] });
    expect(ok.result.bullets).toHaveLength(1);
    for (const after of ["Operated Kafka, cutting incidents by 30%", "Operated Kafka, cutting incidents by [add metric: 30%]", "Operated Kafka on Kubernetes by [add metric]"]) {
      expect(run({ bullets: [{ id: 1, after }] }).result.bullets).toEqual([]);
    }
    const r = { ...RESUME, experience: [{ ...RESUME.experience[0], bullets: ["Shipped 3 machine learning features"] }] };
    expect(buildTailorResult(r, JOB, { bullets: [{ id: 0, after: "Shipped 3 machine learning features in Python, lifting usage by [add metric]" }] }).result.bullets).toEqual([]);
    expect(run({ bullets: [{ id: 1, after: `Operated Kafka ${"for Python data pipelines ".repeat(10)}` }] }).result.bullets).toEqual([]); // > 220 chars
  });
  it("summary must be exactly 3 lines, each naming a resume fact", () => {
    expect(run({}).result.summary?.after).toBe(base.summaryLines.join("\n"));
    expect(run({ summaryLines: base.summaryLines.slice(0, 2) }).result.summary).toBeNull();
    expect(run({ summaryLines: [...base.summaryLines.slice(0, 2), "Passionate team player"] }).result.summary).toBeNull();
  });
  it("keywords: top 15 ranked, inResume flags; skillsSection only evidenced, job priority first", () => {
    const { result } = run({ skills: { functional: ["data pipelines", "on-call leadership"], technical: ["Kubernetes", "Docker", "Kafka"] } });
    expect(result.keywords!.length).toBeLessThanOrEqual(15);
    expect(result.keywords!.map((k) => k.priority)).toEqual(result.keywords!.map((_, i) => i + 1));
    expect(result.keywords!.find((k) => k.term === "kubernetes")).toMatchObject({ inResume: false });
    expect(result.keywords!.find((k) => k.term === "python")).toMatchObject({ inResume: true });
    expect(result.skillsSection!.functional).toEqual(["data pipelines"]);
    expect(result.skillsSection!.technical).toEqual(expect.arrayContaining(["Python", "Kafka", "Docker"]));
    expect(result.skillsSection!.technical).not.toContain("Kubernetes");
    expect(result.skillsSection!.technical.indexOf("Python")).toBeLessThan(result.skillsSection!.technical.indexOf("Docker"));
    const copy = applyTailor(RESUME, result, [], false, true);
    expect(copy.skillGroups).toEqual(result.skillsSection);
    expect(copy.skills.slice(0, 2)).toEqual(result.skillsSection!.technical.slice(0, 2));
  });
});
