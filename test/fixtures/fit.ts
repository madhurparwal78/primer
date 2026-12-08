import type { Resume } from "@/lib/types";

/** Fit-score calibration fixtures: a strong React frontend resume, a matching React job, an unrelated job. */
export const REACT_RESUME: Resume = {
  name: "Sam Lee", headline: "Frontend engineer (React, TypeScript)", email: "sam@example.com", phone: "", location: "Bengaluru",
  links: [], summary: "Frontend engineer with 5 years building React and Next.js apps with TypeScript, focused on performance and accessibility.",
  experience: [
    { company: "Shopwise", title: "Senior Frontend Engineer", location: "Remote", start: "2022", end: "now", bullets: [
      "Rebuilt the checkout in React and TypeScript with Redux, cutting load time 40% by code-splitting with Webpack",
      "Led the design system in Storybook used by 6 teams; added WCAG accessibility checks to CI",
      "Wrote Jest and Playwright tests, raising coverage from 45% to 85%",
    ] },
    { company: "Pixel Labs", title: "Frontend Developer", location: "Bengaluru", start: "2019", end: "2022", bullets: [
      "Built responsive dashboards in React with GraphQL and REST APIs",
      "Migrated styling from Sass to Tailwind CSS",
    ] },
  ],
  education: [{ school: "VTU", degree: "B.E. Computer Science", start: "2015", end: "2019", details: "" }],
  skills: ["React", "TypeScript", "JavaScript", "Next.js", "Redux", "HTML", "CSS", "Tailwind", "GraphQL", "Jest", "Playwright", "Webpack", "Git", "Figma"],
  projects: [],
};

export const REACT_JOB = {
  title: "Senior Frontend Engineer (React)",
  company: "Brightloop",
  description: `About the role
We're looking for a frontend engineer to own our customer-facing web app. You will work closely with design and product
teams in a fast-paced environment and help shape our culture.

Requirements
- 4+ years of experience building production web apps with React and TypeScript
- Strong JavaScript, HTML and CSS fundamentals; responsive design
- Experience with state management (Redux or similar) and REST or GraphQL APIs
- Testing with Jest, React Testing Library or Playwright
- Care for accessibility and web performance

Nice to have
- Next.js
- Experience with design systems and Storybook
- Some Node.js

Benefits: competitive salary, remote-friendly, learning budget.`,
};

export const NURSE_JOB = {
  title: "Registered Nurse - ICU",
  company: "City Hospital",
  description: `Join our ICU team. Responsibilities include patient assessment, medication administration, and coordinating care
with physicians. Requirements: active RN license, BLS and ACLS certification, 2+ years of critical care experience.
Excellent communication skills and the ability to work night shifts. Competitive benefits and a supportive team.`,
};
