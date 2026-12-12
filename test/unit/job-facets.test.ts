import { describe, it, expect } from "vitest";
import { descriptionSalaries, facetsOf, jobTypeOf, listingSalaries, salaryRanges, seniorityOf, workModeOf, yearsBucket } from "@/lib/jobsearch/facets";

const first = (salary: string) => listingSalaries({ salary, description: "" })[0] ?? null;
const usd = (min: number, max = min) => ({ min, max, currency: "USD" });

describe("salary: the salary field (real dev-DB samples)", () => {
  it.each([
    ["$170k to $200k base + profit share", usd(170_000, 200_000)],
    ["₹45-65 LPA", { min: 4_500_000, max: 6_500_000, currency: "INR" }],
    ["₹12–22 LPA", { min: 1_200_000, max: 2_200_000, currency: "INR" }],
    ["£45k–£175k", { min: 45_000, max: 175_000, currency: "GBP" }],
    ["£40k–£60k", { min: 40_000, max: 60_000, currency: "GBP" }],
    ["US: $20/hr + equity; India: USD 1,500/month", usd(41_600)],
    ["$3.5k–$5k/month", usd(42_000, 60_000)],
    ["USD 50,000–USD 80,000", usd(50_000, 80_000)],
    ["$204K – $280K • Offers Equity • Offers Bonus", usd(204_000, 280_000)],
    ["$168K – $284.9K • Offers Equity", usd(168_000, 284_900)],
    ["$188,000 – $259,250 • Offers Equity", usd(188_000, 259_250)],
    ["INR 6,612,000–INR 6,612,600", { min: 6_612_000, max: 6_612_600, currency: "INR" }],
    ["$100K–$120K CAD base + 10–20% performance pay", { min: 100_000, max: 120_000, currency: "CAD" }],
    ["$185K–$215K (SF/NY), CA$170K–$240K (Toronto) + equity", usd(185_000, 215_000)],
    ["€150K-€200K + Equity", { min: 150_000, max: 200_000, currency: "EUR" }],
    ["$120k–$190k + health, 401(k)", usd(120_000, 190_000)],
    ["$57K - $67K", usd(57_000, 67_000)],
    ["Up to $150k", usd(150_000)],
    ["$120k+", usd(120_000)],
    ["18,00,000 - 24,00,000 INR per annum", { min: 1_800_000, max: 2_400_000, currency: "INR" }],
  ])("%s", (text, want) => expect(first(text)).toEqual(want));

  it.each([
    "Visa + €10k Signing Bonus",
    "INR 1 per-year-salary",
    "USD 2,400",
    "USD 240–USD 280",
    "Full-Time Distru is transforming into an AI Native ERP with best in class headle",
    "¥10M to ¥14M per year",
    "$100k - $900k",
    "$200k - $150k",
  ])("not listed: %s", (text) => expect(first(text)).toBeNull());

  it("every range in the text, so a chosen currency can win", () => {
    expect(salaryRanges("$185K–$215K (SF/NY), CA$170K–$240K (Toronto) + equity").map((s) => s.currency)).toEqual(["USD", "CAD"]);
    expect(salaryRanges("US: $20/hr + equity; India: USD 1,500/month")).toEqual([usd(41_600), usd(18_000)]);
  });
});

describe("salary: description fallback", () => {
  it("Greenhouse pay transparency with &mdash; and a trailing code", () => {
    expect(descriptionSalaries("…relevant education or training. US Pay Range $188,500 &mdash; $282,700 USD  Join Us")).toEqual([usd(188_500, 282_700)]);
    expect(descriptionSalaries("The salary range for this position for candidates located in Canada is between: $120,000 &mdash; $165,000 CAD  The Okta Experience"))
      .toEqual([{ min: 120_000, max: 165_000, currency: "CAD" }]);
  });
  it("European thousands separators", () => {
    expect(descriptionSalaries("The salary range for this role is: €67.000 &mdash; €106.000 EUR  Additional Information"))
      .toEqual([{ min: 67_000, max: 106_000, currency: "EUR" }]);
  });
  it("multi-region ranges keep every region, in order", () => {
    const text = "Below is the annual base salary range for candidates located in the San Francisco Bay area is between: $202,000 &mdash; $277,000 USD " +
      "Below is the annual base salary range for candidates located in California (excluding San Francisco Bay Area) is between: $180,000 &mdash; $247,000 USD " +
      "The annual base salary range for this position for candidates located in Canada is between: $162,000 &mdash; $222,000 CAD";
    expect(descriptionSalaries(text)).toEqual([usd(202_000, 277_000), usd(180_000, 247_000), { min: 162_000, max: 222_000, currency: "CAD" }]);
  });
  it("hourly pay in the description", () => {
    expect(descriptionSalaries("Offering compensation of $240–$280 USD per hour.  - Fully remote work.")).toEqual([usd(499_200, 582_400)]);
  });
  it("the salary field wins; the description is used only when the field yields nothing valid", () => {
    expect(listingSalaries({ salary: "USD 240–USD 280", description: "compensation of $240–$280 USD per hour." })).toEqual([usd(499_200, 582_400)]);
    expect(listingSalaries({ salary: "$57K - $67K", description: "Salary: $90,000" })).toEqual([usd(57_000, 67_000)]);
  });
  it("only within 160 characters after a pay word; never percentages, perks or company numbers", () => {
    expect(descriptionSalaries(`Salary ${"x".repeat(170)} $150,000`)).toEqual([]);
    expect(descriptionSalaries("We raised $50,000,000. Engineers love it. $120,000 for nothing")).toEqual([]);
    expect(descriptionSalaries("Compensation: £100K – £180K • 0% – 0.2%")).toEqual([{ min: 100_000, max: 180_000, currency: "GBP" }]);
    expect(descriptionSalaries("Salary & Stock Options - New Hire Home-Office Setup: One-time USD $500 - Monthly Stipend: USD $150 per month")).toEqual([]);
    expect(descriptionSalaries("remote work. Not otherwise $150,000")).toEqual([]);
    expect(descriptionSalaries("Base salary: 15 LPA")).toEqual([{ min: 1_500_000, max: 1_500_000, currency: "INR" }]);
  });
});

describe("salary bands", () => {
  it("USD 10k-2M, INR 1 lakh-10 crore, other currencies unsupported", () => {
    expect(first("$10,000")).toEqual(usd(10_000));
    expect(first("$9,999")).toBeNull();
    expect(first("$2,000,000")).toEqual(usd(2_000_000));
    expect(first("$2,000,001")).toBeNull();
    expect(first("₹1,00,000")).toEqual({ min: 100_000, max: 100_000, currency: "INR" });
    expect(first("₹99,999")).toBeNull();
    expect(first("10 crore")).toEqual({ min: 100_000_000, max: 100_000_000, currency: "INR" });
    expect(first("11 crore")).toBeNull();
  });
});

const wm = (title: string, extra: Partial<{ location: string | null; remote: boolean | null; description: string }> = {}) =>
  workModeOf({ title, location: null, remote: null, description: "", ...extra });
describe("work mode", () => {
  it("hybrid from title/location, or a work phrase in the description", () => {
    expect(wm("Engineer (Hybrid)")).toBe("hybrid");
    expect(wm("Engineer", { location: "Pune - Hybrid", remote: true })).toBe("hybrid");
    expect(wm("Engineer", { description: "This is a hybrid role in Austin." })).toBe("hybrid");
    expect(wm("Engineer", { description: "3 days in the office each week" })).toBe("hybrid");
  });
  it("hybrid retrieval is a technique, not a work mode", () => {
    expect(wm("Search Engineer", { description: "Build hybrid retrieval over BM25 and vectors.", remote: true })).toBe("remote");
  });
  it("remote, on-site, unknown", () => {
    expect(wm("Engineer", { remote: true })).toBe("remote");
    expect(wm("Engineer", { location: "Remote, US" })).toBe("remote");
    expect(wm("Engineer", { location: "Remotely-ish" })).toBeNull();
    expect(wm("Engineer", { remote: false })).toBe("onsite");
    expect(wm("Engineer - Onsite")).toBe("onsite");
    expect(wm("Engineer")).toBeNull();
  });
});

describe("seniority", () => {
  it.each([
    ["Junior Developer", "entry"], ["Software Engineering Intern", "entry"], ["Associate Software Engineer", "entry"], ["Graduate Analyst", "entry"],
    ["Associate Director, Data", "lead"], ["Tech Lead", "lead"], ["Head of AI", "lead"], ["VP Engineering", "lead"], ["Engineering Manager, Platform", "lead"],
    ["Senior Software Engineer", "senior"], ["Sr. Data Scientist", "senior"], ["Staff Engineer", "senior"], ["Principal Architect", "senior"],
    ["Software Engineer II", "mid"], ["Backend Engineer 2", "mid"],
  ])("%s → %s", (title, want) => expect(seniorityOf(title, null)).toBe(want));
  it("word boundaries: International, Leading, Product Manager are not levels", () => {
    expect(seniorityOf("International Sales Engineer", null)).toBeNull();
    expect(seniorityOf("Leading Edge Developer", null)).toBeNull();
    expect(seniorityOf("Product Manager", null)).toBeNull();
    expect(seniorityOf("Seniority Analyst", null)).toBeNull();
  });
  it("falls back to years asked", () => {
    expect(seniorityOf("Software Engineer", 1)).toBe("entry");
    expect(seniorityOf("Software Engineer", 2)).toBe("mid");
    expect(seniorityOf("Software Engineer", 4)).toBe("mid");
    expect(seniorityOf("Software Engineer", 5)).toBe("senior");
  });
});

describe("job type and years", () => {
  it("title first, then the first 600 characters of the description", () => {
    expect(jobTypeOf("Data Science Intern", "Full-time")).toBe("internship");
    expect(jobTypeOf("Engineer (Contract)", "")).toBe("contract");
    expect(jobTypeOf("Engineer", "This is a part-time role")).toBe("part_time");
    expect(jobTypeOf("Engineer", "Full time, permanent")).toBe("full_time");
    expect(jobTypeOf("Engineer", `${"x".repeat(600)} part-time`)).toBeNull();
    expect(jobTypeOf("International Engineer", "")).toBeNull();
  });
  it("years buckets", () => {
    expect([null, 0, 2, 3, 5, 6, 20].map(yearsBucket)).toEqual([null, "0-2", "0-2", "3-5", "3-5", "6+", "6+"]);
  });
});

describe("facetsOf", () => {
  const l = { id: "a", fetchedAt: new Date(0), title: "Senior Engineer", location: "Toronto", remote: false,
    salary: "$185K–$215K (SF/NY), CA$170K–$240K (Toronto)", description: "5+ years of experience. Full-time." };
  it("parses every facet; the chosen currency picks among several ranges", () => {
    expect(facetsOf(l)).toEqual({ salary: usd(185_000, 215_000), workMode: "onsite", seniority: "senior", yearsAsked: 5, jobType: "full_time" });
    expect(facetsOf(l, "CAD").salary).toEqual({ min: 170_000, max: 240_000, currency: "CAD" });
    expect(facetsOf(l, "INR").salary).toEqual(usd(185_000, 215_000));
  });
  it("is cached by id + fetched_at", () => {
    expect(facetsOf({ ...l, description: "" }).yearsAsked).toBe(5);
    expect(facetsOf({ ...l, fetchedAt: new Date(1), description: "" }).yearsAsked).toBeNull();
  });
});
