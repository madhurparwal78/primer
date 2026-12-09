import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  adzunaCountry, cleanText, DEFAULT_SOURCES, parseAdzuna, parseArbeitnow, parseAshby, parseGreenhouse, parseHn, parseHnComment,
  parseJobSpy, parseLever, parseRemoteOk, parseRemotive, sourceList, type ListingIn,
} from "@/lib/jobsearch/sources";
import { dedupe, dedupeKey, fitScore, matchesSearch } from "@/lib/jobsearch/search";
import { buildPrep } from "@/lib/jobsearch/prep";
import { RESUME } from "./resume.test";
import { PLACEHOLDER } from "@/lib/grounding";

const fx = (f: string) => JSON.parse(readFileSync(path.join(__dirname, "../fixtures/jobs", f), "utf8"));
const valid = (ls: ListingIn[]) => {
  expect(ls.length).toBeGreaterThan(0);
  for (const l of ls) {
    expect(l.title && l.company && l.externalId).toBeTruthy();
    expect(l.url).toMatch(/^https:\/\//);
    expect(l.description.length).toBeLessThanOrEqual(8000);
    expect(l.description).not.toMatch(/<\/?(p|div|li|span)\b|&lt;|&amp;/);
    if (l.postedAt) expect(Number.isNaN(Date.parse(l.postedAt))).toBe(false);
  }
};

describe("job source parsers (real responses, trimmed)", () => {
  it("Remotive", () => {
    const ls = parseRemotive(fx("remotive.json"));
    valid(ls);
    expect(ls[0]).toMatchObject({ source: "remotive", title: "Tier III Service Desk Engineer", company: "Unio Digital", location: "Worldwide", remote: true });
    expect(ls[0].postedAt).toBe("2026-12-07T01:10:52.000Z"); // zone-less timestamp read as UTC
  });
  it("Remote OK skips the legal notice and keeps the source url for attribution", () => {
    const ls = parseRemoteOk(fx("remoteok.json"));
    valid(ls);
    expect(ls).toHaveLength(3);
    expect(ls[0]).toMatchObject({ source: "remoteok", title: "Implementation Specialist", company: "BusRight", remote: true });
    expect(ls[0].url).toMatch(/remoteok\.com/i);
  });
  it("Arbeitnow decodes escaped HTML", () => {
    const ls = parseArbeitnow(fx("arbeitnow.json"));
    valid(ls);
    expect(ls[0]).toMatchObject({ source: "arbeitnow", company: "Alaika", location: "München, Bavaria", remote: false });
  });
  it("HN: top-level comments only, company | role | location from the first line", () => {
    const ls = parseHn(fx("hn-comments.json"), "50716606");
    valid(ls);
    expect(ls.every((l) => l.source === "hn")).toBe(true);
    expect(ls.map((l) => l.company)).not.toContain(""); // the reply comment is skipped
    const stride = ls.find((l) => l.company === "Stride")!;
    expect(stride).toMatchObject({ title: "Head of AI", location: "Manchester, UK", remote: null });
    const serendy = ls.find((l) => l.company === "Serendy")!;
    expect(serendy.title).toMatch(/Senior Mobile Engineer/);
    expect(serendy.remote).toBe(true);
    expect(parseHnComment({ objectID: "1", comment_text: "Just a reply without pipes" })).toBeNull();
  });
  it("Adzuna (documented response shape) + country from location", () => {
    const ls = parseAdzuna({ results: [{ id: 129698749, title: "<strong>JavaScript</strong> Developer", description: "Remote friendly React role&hellip;",
      created: "2026-12-01T10:00:00Z", redirect_url: "https://www.adzuna.in/jobs/land/ad/129698749", company: { display_name: "Acme" },
      location: { display_name: "Bengaluru, Karnataka" }, salary_min: 1200000, salary_max: 1800000 }] }, "in");
    valid(ls);
    expect(ls[0]).toMatchObject({ source: "adzuna", externalId: "in:129698749", title: "JavaScript Developer", remote: true, salary: "₹1,200,000–₹1,800,000" });
    expect(adzunaCountry("Bangalore, India")).toBe("in");
    expect(adzunaCountry("London")).toBe("gb");
    expect(adzunaCountry(null)).toBe("us");
  });
  it("Greenhouse / Lever / Ashby boards", () => {
    const gh = parseGreenhouse(fx("greenhouse.json"), "stripe");
    valid(gh);
    expect(gh[0]).toMatchObject({ source: "greenhouse", company: "Stripe", location: "San Francisco, CA" });
    const lv = parseLever(fx("lever.json"), "palantir");
    valid(lv);
    expect(lv[0]).toMatchObject({ source: "lever", company: "Palantir", title: "Administrative Business Partner", remote: false });
    const ab = parseAshby(fx("ashby.json"), "ramp");
    valid(ab);
    expect(ab[0]).toMatchObject({ source: "ashby", company: "Ramp", title: "Software Engineer, Security, Cloud", remote: true });
    expect(ab[0].salary).toMatch(/\$/);
  });
  it("JobSpy sidecar output: one source per site", () => {
    const ls = parseJobSpy({ jobs: [{ id: "li-1", site: "linkedin", url: "https://www.linkedin.com/jobs/view/1", title: "Frontend Developer", company: "Acme", location: "Remote", is_remote: true, description: null, date_posted: "2026-12-07" }] });
    expect(ls[0]).toMatchObject({ source: "linkedin", remote: true, description: "" });
  });
  it("cleanText strips tags/scripts, decodes entities, caps length", () => {
    expect(cleanText("<p>A &amp; B</p><script>x()</script><ul><li>One</li></ul>")).toBe("A & B\n\n- One");
    expect(cleanText("x".repeat(9000))).toHaveLength(8000);
  });
});

describe("filtering, dedupe, scoring", () => {
  const base: ListingIn = { source: "x", externalId: "1", title: "Senior Front-End Engineer", company: "Acme Inc.", location: "Remote, US",
    remote: true, salary: null, url: "https://x.test/1", description: "React, TypeScript and CSS.", postedAt: null };
  it("query words with synonyms, remote and location", () => {
    expect(matchesSearch(base, { query: "frontend developer", location: null, remote: true })).toBe(true);
    expect(matchesSearch(base, { query: "backend developer", location: null, remote: false })).toBe(false);
    expect(matchesSearch({ ...base, remote: false, location: "Berlin" }, { query: "frontend", location: null, remote: true })).toBe(false);
    expect(matchesSearch({ ...base, remote: null, location: "Berlin, DE" }, { query: "frontend", location: "Berlin", remote: false })).toBe(true);
    expect(matchesSearch({ ...base, remote: null, location: "Paris" }, { query: "frontend", location: "Berlin", remote: false })).toBe(false);
  });
  it("dedupes the same job across sources (company suffixes, punctuation, remote locations), first wins", () => {
    const other = { ...base, source: "remoteok", company: "ACME", title: "Senior Frontend Engineer", location: "Worldwide" };
    expect(dedupeKey(base)).toBe(dedupeKey({ ...other, title: "Senior Front-End Engineer" }));
    expect(dedupe([base, { ...other, title: "Senior Front-End Engineer" }, { ...base, title: "Designer" }]).map((l) => l.source)).toEqual(["x", "x"]);
    expect(dedupe(parseGreenhouse(fx("greenhouse.json"), "stripe"))).toHaveLength(1); // two real identical postings
  });
  it("fit score: deterministic, skills weighted, similarity counts, reasons + missing", () => {
    const job = { title: "Backend Engineer (Python, Kafka)", company: "Acme", description: "We use Python, Kafka and PostgreSQL. Required: Kubernetes, Go." };
    const hi = fitScore(RESUME, job, 0.6);
    expect(hi).toEqual(fitScore(RESUME, job, 0.6));
    expect(hi.score).toBeGreaterThan(fitScore(RESUME, job, 0.1).score);
    expect(hi.score).toBeGreaterThanOrEqual(0);
    expect(hi.score).toBeLessThanOrEqual(100);
    expect(hi.reasons[0]).toMatch(/python/);
    expect(hi.missing).toEqual(expect.arrayContaining(["kubernetes"]));
    expect(fitScore(RESUME, { ...job, title: "Pastry Chef", description: "Bake croissants and bread." }, 0.1).score).toBeLessThan(hi.score);
    expect(fitScore(null, job, 0.8)).toMatchObject({ score: 100, missing: [] });
  });
});

describe("apply prep guard", () => {
  const job = "Backend Engineer at Acme\nPython and PostgreSQL. Kafka a plus.";
  it("drops fabricated sentences, keeps grounded ones and placeholders, fills to 4-6 answers", () => {
    const out = {
      coverLetter: "Dear Hiring Manager,\nI build data pipelines with Python and PostgreSQL at Acme. I grew revenue 300% at Google. I'd bring that to Acme [add detail].\nSincerely, Ada",
      answers: [{ question: "Why us?", answer: "I ran Kafka at Acme." }, { question: "Experience?", answer: "12 years at Microsoft." }],
    };
    const r = buildPrep(RESUME, job, out, { company: "Acme", role: "Backend Engineer" });
    expect(r.coverLetter).toContain("Python and PostgreSQL at Acme");
    expect(r.coverLetter).toContain(PLACEHOLDER);
    expect(r.coverLetter).not.toMatch(/Google|300/);
    expect(r.answers[1]).toEqual({ question: "Experience?", answer: PLACEHOLDER });
    expect(r.answers.length).toBeGreaterThanOrEqual(4);
    expect(r.answers.length).toBeLessThanOrEqual(6);
    expect(r.dropped).toBe(2);
  });
  it("an all-fabricated letter falls back to a placeholder template", () => {
    const r = buildPrep(RESUME, job, { coverLetter: "I led Google's Zurich office for 9 years." }, { company: "Acme", role: "Backend Engineer" });
    expect(r.coverLetter).toMatch(/Backend Engineer role at Acme/);
    expect(r.coverLetter).toContain(PLACEHOLDER);
  });
});

describe("sources registry + no automatic submission", () => {
  it("scraper is off by default and owner-only; Adzuna disabled without keys", () => {
    const owner = sourceList(true);
    const user = sourceList(false);
    expect(owner.find((s) => s.id === "jobspy")).toMatchObject({ kind: "scraper", enabled: false, ownerOnly: true });
    expect(owner.find((s) => s.id === "adzuna")).toMatchObject({ needsKey: true, enabled: false });
    expect(DEFAULT_SOURCES).not.toContain("jobspy");
    process.env.ENABLE_JOBSPY = "true";
    process.env.JOBSPY_URL = "http://jobspy:8000";
    try {
      expect(sourceList(true).find((s) => s.id === "jobspy")!.enabled).toBe(true);
      expect(sourceList(false).find((s) => s.id === "jobspy")!.enabled).toBe(false);
    } finally {
      delete process.env.ENABLE_JOBSPY;
      delete process.env.JOBSPY_URL;
    }
    expect(user.filter((s) => s.enabled).map((s) => s.id)).toEqual(["greenhouse", "lever", "ashby", "remotive", "remoteok", "arbeitnow", "hn", "himalayas", "jobicy"]);
  });
  it("job-search code only GETs job data; the only write request goes to our own jobspy sidecar's /search", () => {
    const root = path.join(__dirname, "../../src");
    const files = [
      ...readdirSync(path.join(root, "lib/jobsearch")).map((f) => path.join(root, "lib/jobsearch", f)),
      ...["job-searches", "job-matches", "job-sources", "applications"].flatMap((d) => walk(path.join(root, "app/api", d))),
    ];
    const writes = files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/g)].map((m) => `${path.basename(f)}:${m[1]}`));
    expect(writes).toEqual(["sources.ts:POST"]);
    const src = readFileSync(path.join(root, "lib/jobsearch/sources.ts"), "utf8");
    expect(src).toMatch(/politeJson\(`\$\{config\.JOBSPY_URL!\.replace\(\/\\\/\$\/, ""\)\}\/search`, \{\s*method: "POST"/);
    // No code path fetches an application/apply URL.
    for (const f of files) expect(readFileSync(f, "utf8")).not.toMatch(/fetch\([^)]*(apply|applyUrl|apply_url)/i);
    expect(readFileSync(path.join(__dirname, "../../jobspy/server.py"), "utf8")).not.toMatch(/requests\.post|urlopen|apply/i);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
