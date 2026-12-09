import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { extractText, fallbackParse, groundDraft, sniff } from "@/lib/resume-import";

const fx = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url));

describe("resume import", () => {
  it("sniffs by magic bytes and requires a matching extension", () => {
    expect(sniff(fx("resume.pdf"), "cv.pdf")).toBe("pdf");
    expect(sniff(fx("resume.docx"), "cv.docx")).toBe("docx");
    expect(sniff(fx("resume.txt"), "cv.md")).toBe("text");
    expect(sniff(fx("resume.pdf"), "cv.docx")).toBeNull();
    expect(sniff(fx("resume.docx"), "cv.txt")).toBeNull();
    expect(sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), "cv.txt")).toBeNull();
    expect(sniff(Buffer.from("PK\x03\x04 not a word file"), "cv.docx")).toBeNull();
  });
  it("extracts the same text from PDF, DOCX and TXT", async () => {
    for (const [f, k] of [["resume.pdf", "pdf"], ["resume.docx", "docx"], ["resume.txt", "text"]] as const) {
      const t = await extractText(fx(f), k);
      expect(t).toContain("Built REST APIs in Go for parcel booking used by 300 merchants");
      expect(t).toContain("sam@example.com");
    }
  });
  it("groundDraft keeps only what the text says", () => {
    const text = fx("resume.txt").toString();
    const { resume, dropped } = groundDraft({
      name: "Sam Rivera", email: "sam@example.com", phone: "+1 555 0100",
      experience: [{ title: "Backend Developer", company: "Parcelly", start: "2022", end: "Present",
        bullets: ["Built REST APIs in Go for parcel booking used by 300 merchants", "Grew revenue 300% at Google"] },
        { title: "Staff Engineer", company: "Initech", bullets: [] }],
      links: [{ label: "Blog", url: "https://sam.example.com" }], skills: ["Go", "Kubernetes"],
    }, text);
    expect(resume.experience).toEqual([expect.objectContaining({ company: "Parcelly", bullets: ["Built REST APIs in Go for parcel booking used by 300 merchants"] })]);
    expect(resume.phone).toBe("");
    expect(resume.links).toEqual([]);
    expect(resume.skills).toEqual(["Go"]);
    expect(dropped).toBe(7); // bullet, title, company, phone, link label + url, skill
  });
  it("fallback parser: contact, sections, bullets, dates as written", () => {
    const r = fallbackParse(fx("resume.txt").toString());
    expect(r).toMatchObject({ name: "Sam Rivera", headline: "Backend Developer", email: "sam@example.com", phone: "", skills: ["Go", "PostgreSQL", "Docker", "Python"] });
    expect(r.summary).toMatch(/^Backend developer with 4 years/);
    expect(r.experience).toEqual([{ title: "Backend Developer", company: "Parcelly", location: "", start: "2022", end: "Present",
      bullets: ["Built REST APIs in Go for parcel booking used by 300 merchants", "Designed PostgreSQL schemas and indexes that cut a report query from 9s to 400ms"] }]);
    expect(r.education).toEqual([{ school: "University of Porto, BSc Computer Science", degree: "", start: "2016", end: "2020", details: "" }]);
  });
});

describe("import keeps links and certifications, warns about dropped fields (QA)", () => {
  const text = [
    "Asha Rao", "Data Scientist", "asha@example.com | linkedin.com/in/asha-rao | https://github.com/asharao",
    "Experience", "Data Scientist at Acme, 2021 - present", "- Built a churn model in Python (scikit-learn), cutting churn 8%",
    "Certifications", "- AWS Certified Machine Learning – Specialty (2024)", "- TensorFlow Developer Certificate",
    "Languages", "English, Hindi", "Notice period: 30 days",
  ].join("\n");
  it("puts back lost links and certifications, verbatim", async () => {
    const { keepDropped, fallbackParse } = await import("@/lib/resume-import");
    const lost = { ...fallbackParse(text), links: [], certifications: [] };
    const { resume, warnings } = keepDropped(lost, text);
    expect(resume.links.map((l) => l.url)).toEqual(["https://github.com/asharao", "https://linkedin.com/in/asha-rao"].sort((a, b) => text.indexOf(a.replace("https://", "")) - text.indexOf(b.replace("https://", ""))));
    expect(resume.certifications).toEqual(["AWS Certified Machine Learning – Specialty (2024)", "TensorFlow Developer Certificate"]);
    expect(warnings.join(" ")).toMatch(/Notice period \("30 days"\)/);
    expect(warnings.join(" ")).toMatch(/Languages/);
    expect(fallbackParse(text).skills).not.toContain("English"); // "Languages" is its own (dropped) section
  });
  it("certifications are part of the resume model", async () => {
    const { ResumeSchema } = await import("@/lib/resume");
    expect(ResumeSchema.safeParse({ name: "A", headline: "", email: "", phone: "", location: "", links: [], summary: "", experience: [], education: [], skills: [], projects: [], certifications: ["CKA"] }).success).toBe(true);
  });
});
