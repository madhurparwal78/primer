// The platform registry: every job/profile platform Primer checks, as typed data. Checks, rewrites, imports and the
// /api/platforms ranking all run from these entries (src/lib/platform-profiles.ts); nothing branches on a platform id.
// Rules and sources: docs/PLATFORM-PROFILES.md.
import type { CareerLevel, Region, RoleFamily } from "@/lib/types";

export type Category = "network" | "job_board" | "startup" | "campus" | "proof_of_skill" | "portfolio" | "freelance";
export type Relevance = "core" | "useful" | "optional";
/** "text": pasted "Label: value" text (.txt/.md). "linkedin-pdf": LinkedIn's "Save to PDF" layout. */
export type ImportFormat = "text" | "linkedin-pdf";
/** How the user gets each import file, per format (the platform's name/fields fill the text steps). */
const IMPORT_STEPS: Record<ImportFormat, (d: PlatformDef) => string[]> = {
  "linkedin-pdf": () => ["Open your LinkedIn profile (Me → View profile).", "Click More (or Resources) → Save to PDF.", "Upload that PDF here."],
  text: (d) => [`Open your ${d.name} profile and copy each section.`,
    `Paste it into a .txt file as "Label: value" lines using these labels: ${d.fields.map((f) => f.label).join(", ")}.`, "Upload the .txt file here."],
};

/**
 * A profile field. Keys headline, about, experience, skills, location and openToWork are PlatformProfile columns;
 * any other key is stored in `extras`. maxLen: characters (experience: each role's description); maxItems: list size.
 */
export interface FieldSpec { key: string; label: string; maxLen?: number; minLen?: number; maxItems?: number; required?: boolean }

/**
 * The generic check set. A check is N/A (skipped) when it has nothing to look at, e.g. a length check on an empty field.
 * Limits default to the field's maxLen/minLen/maxItems. Strings count as lists split on commas/semicolons/new lines.
 */
export type Check =
  | { type: "present"; any?: boolean; keys?: string[] } // every field filled (any: at least one); keys: every list item has them
  | { type: "minLen"; n?: number }
  | { type: "maxLen"; n?: number; key?: string }        // key: per list item (e.g. each role's description)
  | { type: "count"; min?: number; max?: number }
  | { type: "keywords"; terms: "role" | "target" | "evidenced"; within?: number } // role title / any target term (starting before `within`) / every target skill the resume shows
  | { type: "metric" }                                  // has a measurable result
  | { type: "specific" }                                // no generic soft skills
  | { type: "matches"; pattern: string; not?: boolean } // case-insensitive regex over the trimmed value
  | { type: "fresh"; days: number }                     // saved within `days`
  | { type: "consistent" };                             // titles, companies, dates match the resume

/**
 * One rule. Rules sharing `item` (default: the field key) form one check item; the first failing rule sets its status.
 * `when` gates a rule (the item is left out if no rule applies). why/fix may use {n} {len} {count} {over} {role}
 * {terms} {missing} {first}; {count|role} / {count|mismatch|mismatches} print the number with the noun pluralized.
 */
export interface Rule {
  id: string; item?: string; label?: string; field?: string | string[]; when?: Check; check: Check;
  level: "fail" | "warn"; why: string; source: string; fix: string;
}

export interface PlatformDef {
  name: string; url: string; category: Category; regions: Region[];
  roleFamilies: Partial<Record<RoleFamily, "core" | "useful">>;
  fields: FieldSpec[]; rules: Rule[]; import: ImportFormat[]; whyItMatters: string;
}

const ALL = (r: "core" | "useful"): PlatformDef["roleFamilies"] =>
  Object.fromEntries((["software", "data", "product", "design", "sales", "marketing", "operations", "other"] as const).map((f) => [f, r]));
const BOTH: Region[] = ["india", "global"];
const POLICY = "docs/PLATFORM-PROFILES.md#cross-platform";

// Shared rule shapes (the ids and sources stay per platform).
const present = (id: string, field: string, why: string, source: string, fix: string, level: Rule["level"] = "fail", item?: string): Rule =>
  ({ id, field, item, check: { type: "present" }, level, why, source, fix });
const maxLen = (id: string, field: string, source: string): Rule =>
  ({ id, field, check: { type: "maxLen" }, level: "fail", why: "the limit is {n} characters; yours is {len}.", source, fix: "Cut it to {n} characters." });
const roleIn = (id: string, field: string, source: string): Rule =>
  ({ id, field, check: { type: "keywords", terms: "role" }, level: "warn", why: "recruiters search the exact title \"{role}\".", source, fix: "Put \"{role}\" in it." });
const keywordsEarly = (id: string, field: string, within: number, source: string): Rule =>
  ({ id, field, check: { type: "keywords", terms: "target", within }, level: "warn", why: `only the first ~${within} characters show at first, and none of your target keywords is there.`, source, fix: "Open with your role and {terms}." });
const proof = (id: string, field: string, source: string): Rule =>
  ({ id, field, check: { type: "metric" }, level: "warn", why: "no measurable result: readers take a real number as proof.", source, fix: "Add one real result with its number from your resume, or \"[add detail]\"." });
const skillCap = (id: string, source: string, level: Rule["level"] = "fail"): Rule =>
  ({ id, field: "skills", check: { type: "count" }, level, why: "at most {n} skills.", source, fix: "Remove {over} of the least relevant." });
const evidenced = (id: string, source: string): Rule =>
  ({ id, field: "skills", check: { type: "keywords", terms: "evidenced" }, level: "warn", why: "your resume shows {terms} but the profile never says so.", source, fix: "Add {terms}." });
const specific = (id: string, source: string): Rule =>
  ({ id, field: "skills", check: { type: "specific" }, level: "warn", why: "recruiters search tools, not \"{first}\".", source, fix: "Replace {terms} with specific skills." });
const fewSkills = (id: string, min: number, advice: string, source: string): Rule =>
  ({ id, field: "skills", check: { type: "count", min }, level: "warn", why: `{len} skills; ${advice} specific ones match more searches.`, source, fix: "Add more specific skills you can be interviewed on." });
const rolesComplete = (id: string, source: string): Rule[] => [
  present(id, "experience", "job titles feed recruiters' title filter.", source, "Add your roles with title, company and dates."),
  { id, field: "experience", check: { type: "present", keys: ["title", "company", "dates"] }, level: "fail", why: "{count|role} without a title, company or dates.", source, fix: "Fill in title, company and dates for every role." },
  { id, field: "experience", check: { type: "maxLen", key: "description" }, level: "fail", why: "role descriptions are limited to {n} characters.", source, fix: "Shorten the long descriptions." },
];
const consistent: Rule = { id: "X-CONSISTENT", item: "consistency", label: "Matches your resume", check: { type: "consistent" }, level: "warn",
  why: "titles, companies and dates must match your resume.", source: POLICY, fix: "Fix {count|mismatch|mismatches}, starting with: {first}" };
const yes = "^(yes|true|on)$";

const LI_FILTERS = "https://www.linkedin.com/help/linkedin/answer/a149683";
const NK = "https://jd2cv.uk/blog/naukri-profile-optimization-guide";
const IN_FIND = "https://www.indeed.com/career-advice/finding-a-job/how-employers-find-your-application-on-indeed";
const IN_READY = "https://in.indeed.com/career-advice/finding-a-job/ready-to-work";
const GH = "https://docs.github.com/en/account-and-profile/tutorials/personalize-your-profile";
const UP = "https://snipework.com/blog/upwork-character-limits-2026";
const IHS = "https://resumegrade.ai/blog/instahyre-hirist-tech-jobs-india";
const CMP = "https://unboxcareer.com/blog/instahyre-vs-cutshort-vs-hirist-india";

const REGISTRY = {
  linkedin: {
    name: "LinkedIn", url: "https://www.linkedin.com", category: "network", regions: BOTH, roleFamilies: ALL("core"), import: ["linkedin-pdf", "text"],
    whyItMatters: "Recruiters everywhere search it first: title, skills, location and Open to Work are Recruiter filters.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 220, required: true }, { key: "about", label: "About", maxLen: 2600 },
      { key: "experience", label: "Experience", maxLen: 2000 }, { key: "skills", label: "Skills", maxItems: 100 },
      { key: "location", label: "Location", required: true }, { key: "openToWork", label: "Open to Work" },
      { key: "customUrl", label: "Custom URL", maxLen: 200 }, { key: "photo", label: "Photo" }, { key: "featured", label: "Featured" },
    ],
    rules: [
      present("LI-HEADLINE", "headline", "recruiters see it first in search results.", "https://howmanywords.app/blog/linkedin-character-limits", "Write a headline with your target title and 2-3 key skills."),
      maxLen("LI-HEADLINE", "headline", "https://howmanywords.app/blog/linkedin-character-limits"),
      roleIn("LI-HEADLINE", "headline", LI_FILTERS),
      { id: "LI-HEADLINE-FRONT", item: "headline_front", label: "Title up front", field: "headline", when: { type: "keywords", terms: "role" },
        check: { type: "keywords", terms: "role", within: 61 }, level: "warn", why: "search cards show only ~60-70 characters (weak evidence).", source: "https://www.lifa.st/linkedin-character-limit", fix: "Move \"{role}\" to the start." },
      present("LI-ABOUT", "about", "it's searched for keywords and read when a recruiter opens your profile.", LI_FILTERS, "Write 3-4 lines: what you do, a real result with a number, your top skills."),
      maxLen("LI-ABOUT", "about", "https://howmanywords.app/blog/linkedin-character-limits"),
      keywordsEarly("LI-ABOUT", "about", 300, LI_FILTERS),
      proof("LI-ABOUT", "about", LI_FILTERS),
      ...rolesComplete("LI-EXPERIENCE", LI_FILTERS),
      { id: "LI-EXPERIENCE", field: "experience", check: { type: "present", keys: ["description"] }, level: "warn", why: "descriptions are searched and highlighted; {count|role} without one.", source: LI_FILTERS, fix: "Add 2-4 lines per role with the skills you used and a result." },
      present("LI-SKILLS", "skills", "recruiters filter on named skills.", "https://www.linkedin.com/help/linkedin/answer/a549047/add-and-remove-skills-on-your-profile", "Add the tools and skills from your resume."),
      skillCap("LI-SKILLS", "https://www.linkedin.com/help/linkedin/answer/a549047/add-and-remove-skills-on-your-profile"),
      evidenced("LI-SKILLS", LI_FILTERS),
      fewSkills("LI-SKILLS", 5, "5 or more", "https://www.linkedin.com/help/linkedin/answer/a549047/add-and-remove-skills-on-your-profile"),
      specific("LI-SKILLS", "https://www.careerflow.ai/blog/how-recruiters-use-linkedin"),
      present("LI-LOCATION", "location", "location is one of the first recruiter filters.", LI_FILTERS, "Set your city (and preferred locations)."),
      present("LI-OTW", "openToWork", "Open to work is a LinkedIn Recruiter filter and spotlight.", "https://www.linkedin.com/help/linkedin/answer/a507508/let-recruiters-know-you-re-open-to-work?lang=en",
        "Turn on Open to Work with your target titles; choose \"Recruiters only\" if you're employed (no photo frame).", "warn", "open_to_work"),
      present("LI-URL", "customUrl", "a custom URL helps recruiters identify your profile.", "https://www.linkedin.com/help/linkedin/answer/a542685/manage-your-public-profile-url?lang=en", "Set a custom URL with your name (Public profile settings → Edit your custom URL).", "warn", "custom_url"),
      { id: "LI-URL", item: "custom_url", field: "customUrl", check: { type: "matches", pattern: "-[0-9a-f]{6,}/?$|\\d{5,}/?$", not: true }, level: "warn", why: "the default URL ends in random characters.",
        source: "https://www.linkedin.com/help/linkedin/answer/a542685/manage-your-public-profile-url?lang=en", fix: "Set a custom URL with your name (Public profile settings → Edit your custom URL)." },
      { id: "LI-PHOTO", field: "photo", when: { type: "present" }, check: { type: "matches", pattern: yes }, level: "warn", why: "profiles with a photo can get up to 21x more views (LinkedIn Help).",
        source: "https://www.linkedin.com/help/linkedin/answer/a545557/settings-for-profile-photo-visibility", fix: "Add a clear, recent photo of yourself." },
      consistent,
    ],
  },
  naukri: {
    name: "Naukri", url: "https://www.naukri.com", category: "job_board", regions: ["india"], roleFamilies: ALL("core"), import: ["text"],
    whyItMatters: "India's largest resume database: recruiters filter Resdex on headline, key skills, CTC, notice period and location.",
    fields: [
      { key: "headline", label: "Resume headline", minLen: 50, maxLen: 250, required: true }, { key: "about", label: "Profile summary", maxLen: 1000 },
      { key: "experience", label: "Employment", maxLen: 2000 }, { key: "skills", label: "Key skills", maxItems: 50, required: true },
      { key: "location", label: "Current location", required: true }, { key: "preferredLocations", label: "Preferred locations", maxLen: 300 },
      { key: "currentCtc", label: "current CTC", maxLen: 50 }, { key: "expectedCtc", label: "expected CTC", maxLen: 50 },
      { key: "noticePeriod", label: "Notice period", maxLen: 50, required: true },
      { key: "totalExperience", label: "Total experience", maxLen: 50 }, { key: "currentDesignation", label: "Current designation", maxLen: 200 }, { key: "currentCompany", label: "Current company", maxLen: 200 },
    ],
    rules: [
      present("NK-HEADLINE", "headline", "recruiters see it first in search results.", "https://firstdayai.in/blog/naukri-resume-headline-examples", "Write a resume headline with your target title and 2-3 key skills."),
      maxLen("NK-HEADLINE", "headline", "https://resumegyani.in/career-advice/how-to-write-resume-headline-naukri"),
      { id: "NK-HEADLINE", field: "headline", check: { type: "minLen" }, level: "fail", why: "Naukri needs at least {n} characters; yours is {len}.", source: "https://resumegyani.in/career-advice/how-to-write-resume-headline-naukri", fix: "Add your years of experience and 3-5 key skills." },
      roleIn("NK-HEADLINE", "headline", NK),
      present("NK-SUMMARY", "about", "it's searched for keywords and read when a recruiter opens your profile.", NK, "Write 3-4 lines: what you do, a real result with a number, your top skills."),
      maxLen("NK-SUMMARY", "about", NK),
      keywordsEarly("NK-SUMMARY", "about", 300, NK),
      proof("NK-SUMMARY", "about", NK),
      ...rolesComplete("NK-CONSISTENT", NK),
      present("NK-SKILLS", "skills", "recruiters filter on named skills.", NK, "Add the tools and skills from your resume."),
      skillCap("NK-SKILLS", "https://firstdayai.in/blog/how-many-key-skills-can-you-add-on-naukri/"),
      evidenced("NK-SKILLS", NK),
      fewSkills("NK-SKILLS", 10, "15-30", "https://firstdayai.in/blog/how-many-key-skills-can-you-add-on-naukri/"),
      specific("NK-SKILLS", NK),
      { id: "NK-LOCATION", item: "location", field: ["location", "preferredLocations"], check: { type: "present", any: true }, level: "fail", why: "location is one of the first recruiter filters.", source: NK, fix: "Set your city (and preferred locations)." },
      { id: "NK-LOCATION", item: "location", label: "Preferred locations", field: "preferredLocations", check: { type: "present" }, level: "warn", why: "preferred locations are a Resdex filter.", source: NK, fix: "Add preferred locations." },
      { id: "NK-CTC", item: "ctc", label: "CTC", field: ["currentCtc", "expectedCtc"], check: { type: "present" }, level: "warn", why: "current and expected CTC are Resdex filters.", source: "https://gethiredai.in/blog/naukri-optimization", fix: "Fill in {missing}." },
      present("NK-NOTICE", "noticePeriod", "notice period is a hard filter; a blank one drops you from \"≤ 30 days\" searches.", "https://gethiredai.in/blog/naukri-optimization", "Set your notice period (or \"Serving notice\" with your last day).", "fail", "notice"),
      { id: "NK-FRESH", item: "fresh", label: "Recently updated", check: { type: "fresh", days: 14 }, level: "warn", why: "recruiters often filter on recently updated profiles (weak evidence).", source: NK, fix: "Review and save your profile every 1-2 weeks while you're searching." },
      consistent,
    ],
  },
  indeed: {
    name: "Indeed", url: "https://www.indeed.com", category: "job_board", regions: BOTH, roleFamilies: { ...ALL("useful"), sales: "core", marketing: "core", operations: "core", other: "core" }, import: ["text"],
    whyItMatters: "The biggest job board in many countries: employers search resumes that are set to searchable.",
    fields: [
      { key: "headline", label: "Job title", maxLen: 100, required: true }, { key: "about", label: "Summary", maxLen: 2000 },
      { key: "experience", label: "Work experience", maxLen: 2000 }, { key: "skills", label: "Skills", maxItems: 100 },
      { key: "location", label: "Location", required: true }, { key: "openToWork", label: "Ready to work" }, { key: "searchable", label: "Searchable" },
    ],
    rules: [
      present("IN-TITLE", "headline", "recruiters see it first in search results.", IN_FIND, "Write a job title with your target title and 2-3 key skills."),
      maxLen("IN-TITLE", "headline", IN_FIND),
      roleIn("IN-TITLE", "headline", IN_FIND),
      { ...present("IN-SUMMARY", "about", "it's searched for keywords and read when an employer opens your profile.", IN_FIND, "Write 3-4 lines: what you do, a real result with a number, your top skills."), level: "warn" },
      maxLen("IN-SUMMARY", "about", IN_FIND),
      keywordsEarly("IN-SUMMARY", "about", 300, IN_FIND),
      proof("IN-SUMMARY", "about", IN_FIND),
      ...rolesComplete("IN-EXPERIENCE", IN_FIND),
      present("IN-SKILLS", "skills", "employers filter on named skills.", IN_FIND, "Add the tools and skills from your resume."),
      skillCap("IN-SKILLS", IN_FIND),
      evidenced("IN-SKILLS", IN_FIND),
      fewSkills("IN-SKILLS", 5, "5 or more", IN_FIND),
      specific("IN-SKILLS", IN_FIND),
      present("IN-LOCATION", "location", "location is one of the first employer filters.", IN_FIND, "Set your city."),
      { id: "IN-SEARCHABLE", field: "searchable", check: { type: "matches", pattern: "^(no|false|off)$", not: true }, level: "fail", why: "employers can only find you, or filter on Ready to work, when your resume is searchable.", source: IN_READY, fix: "Set your Indeed resume/profile to searchable (\"Employers can find you\")." },
      { id: "IN-SEARCHABLE", field: "searchable", check: { type: "matches", pattern: yes }, level: "warn", why: "employers can only find you, or filter on Ready to work, when your resume is searchable.", source: IN_READY, fix: "Set your Indeed resume/profile to searchable (\"Employers can find you\")." },
      present("IN-READY", "openToWork", "employers can filter on Ready to work.", IN_READY, "Turn on Ready to work if you can start soon (anyone searching, incl. your employer, can see it).", "warn", "ready"),
      consistent,
    ],
  },
  glassdoor: {
    name: "Glassdoor", url: "https://www.glassdoor.com", category: "job_board", regions: ["global"], roleFamilies: ALL("useful"), import: ["text"],
    whyItMatters: "Glassdoor Recruiter can find you only if you upload a resume and turn on \"Hiring employers can find you\".",
    fields: [
      { key: "headline", label: "Job title", maxLen: 100, required: true }, { key: "experience", label: "Experience", maxLen: 2000 },
      { key: "skills", label: "Skills", maxItems: 50 }, { key: "location", label: "Location", required: true },
      { key: "visibleToEmployers", label: "Hiring employers can find you" },
    ],
    rules: [
      present("GD-TITLE", "headline", "employers search by job title.", "https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US", "Add your current or target job title."),
      roleIn("GD-TITLE", "headline", "https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US"),
      { id: "GD-VISIBLE", field: "visibleToEmployers", check: { type: "matches", pattern: yes }, level: "warn", why: "your profile is hidden from employers unless you opt in and upload a resume.",
        source: "https://help.glassdoor.com/s/article/Who-can-view-my-Glassdoor-profile?language=en_US", fix: "Profile → Professional profile → turn on \"Hiring employers can find you\" (add your current employer so they can't see it)." },
      ...rolesComplete("GD-EXPERIENCE", "https://help.glassdoor.com/s/article/Resume-Upload-and-Management?language=en_US"),
      present("GD-SKILLS", "skills", "employers search named skills.", "https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US", "Add the tools and skills from your resume.", "warn"),
      evidenced("GD-SKILLS", "https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US"),
      present("GD-LOCATION", "location", "jobs and candidates are matched by location.", "https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US", "Set your city."),
      consistent,
    ],
  },
  wellfound: {
    name: "Wellfound (AngelList Talent)", url: "https://wellfound.com", category: "startup", regions: BOTH,
    roleFamilies: { ...ALL("useful"), software: "core", product: "core", design: "core" }, import: ["text"],
    whyItMatters: "Startup founders hire here directly; the \"Looking for\" line is the first thing they see on your card.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 140, required: true }, { key: "about", label: "Bio", maxLen: 2000 },
      { key: "lookingFor", label: "Looking for", maxLen: 500, required: true }, { key: "experience", label: "Experience", maxLen: 2000 },
      { key: "skills", label: "Skills", maxItems: 30 }, { key: "location", label: "Location" },
    ],
    rules: [
      present("WF-LOOKING", "lookingFor", "it's the first line a recruiter reads on your candidate card.", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out", "Write one line: the role, stage of startup, location/remote and what you want to grow in."),
      maxLen("WF-LOOKING", "lookingFor", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out"),
      present("WF-HEADLINE", "headline", "founders skim it: role, specialty and one proof point.", "https://underdog.io/blog/your-profile-gets-6-seconds-before-your-cv-what-to-put-in-it", "Write \"Role (top tools) | one real result\"."),
      maxLen("WF-HEADLINE", "headline", "https://underdog.io/blog/your-profile-gets-6-seconds-before-your-cv-what-to-put-in-it"),
      roleIn("WF-HEADLINE", "headline", "https://underdog.io/blog/your-profile-gets-6-seconds-before-your-cv-what-to-put-in-it"),
      present("WF-COMPLETE", "about", "a complete profile is matched to more startups.", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out", "Add a short bio: what you've built and for whom.", "warn"),
      proof("WF-COMPLETE", "about", "https://wellfound.com/blog/how-to-make-your-wellfound-profile-stand-out-to-recruiters"),
      ...rolesComplete("WF-EXPERIENCE", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out"),
      present("WF-SKILLS", "skills", "matching uses your skills.", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out", "Add the tools and skills from your resume.", "warn"),
      evidenced("WF-SKILLS", "https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out"),
      consistent,
    ],
  },
  ycombinator: {
    name: "Y Combinator Work at a Startup", url: "https://www.workatastartup.com", category: "startup", regions: ["global"],
    roleFamilies: { ...ALL("useful"), software: "core", product: "core", design: "core" }, import: ["text"],
    whyItMatters: "One profile is visible to every hiring YC company; founders search it and message you directly.",
    fields: [
      { key: "headline", label: "What you do (one line)", maxLen: 140, required: true }, { key: "about", label: "About you", maxLen: 2000 },
      { key: "projects", label: "Best projects (with links)", maxLen: 1000 }, { key: "lookingFor", label: "What you want next", maxLen: 500 },
      { key: "experience", label: "Experience", maxLen: 2000 }, { key: "skills", label: "Skills", maxItems: 30 },
    ],
    rules: [
      present("YC-ONELINER", "headline", "founders decide from one line on what you do.", "https://www.workatastartup.com/", "Write one concrete line: your role and what you build."),
      maxLen("YC-ONELINER", "headline", "https://www.workatastartup.com/"),
      roleIn("YC-ONELINER", "headline", "https://www.workatastartup.com/"),
      present("YC-PROJECTS", "projects", "founders look for things you've built, with links.", "https://applygoat.com/blogs/y-combinator-work-at-a-startup-review-how-to-actually-get-seen-in-2026", "Add your two best projects with links and one result each.", "warn"),
      present("YC-NEXT", "lookingFor", "saying what you want next helps founders self-select.", "https://applygoat.com/blogs/y-combinator-work-at-a-startup-review-how-to-actually-get-seen-in-2026", "Write one line on the role and kind of startup you want.", "warn"),
      proof("YC-ABOUT", "about", "https://applygoat.com/blogs/y-combinator-work-at-a-startup-review-how-to-actually-get-seen-in-2026"),
      ...rolesComplete("YC-EXPERIENCE", "https://www.workatastartup.com/"),
      consistent,
    ],
  },
  foundit: {
    name: "foundit (Monster India)", url: "https://www.foundit.in", category: "job_board", regions: ["india"], roleFamilies: ALL("useful"), import: ["text"],
    whyItMatters: "Recruiters search its resume database by key skills and resume title, and see salary and experience first.",
    fields: [
      { key: "headline", label: "Resume title", maxLen: 250, required: true }, { key: "about", label: "Profile summary", maxLen: 1000 },
      { key: "experience", label: "Employment", maxLen: 2000 }, { key: "skills", label: "Key skills", maxItems: 50, required: true },
      { key: "location", label: "Current location", required: true }, { key: "currentCtc", label: "current salary", maxLen: 50 },
    ],
    rules: [
      present("FI-TITLE", "headline", "recruiters can search only the resume title and key skills.", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf", "Write a specific title, e.g. \"3 years of Java/J2EE\"."),
      maxLen("FI-TITLE", "headline", "https://www.foundit.in/career-advice/profile-headline/"),
      roleIn("FI-TITLE", "headline", "https://www.foundit.in/career-advice/profile-headline/"),
      present("FI-SKILLS", "skills", "recruiters search the key skills field (and a primary-skill filter).", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf", "Add the tools and skills from your resume."),
      skillCap("FI-SKILLS", "https://resumegrade.ai/blog/foundit-monster-india-profile-ranking-resume-tips", "warn"),
      evidenced("FI-SKILLS", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf"),
      specific("FI-SKILLS", "https://resumegrade.ai/blog/foundit-monster-india-profile-ranking-resume-tips"),
      present("FI-SUMMARY", "about", "recruiters read it after the result card.", "https://www.foundit.in/career-advice/professional-resume-summary-examples-writing-tips/", "Write 3-4 lines with a real result.", "warn"),
      maxLen("FI-SUMMARY", "about", "https://www.foundit.in/career-advice/professional-resume-summary-examples-writing-tips/"),
      proof("FI-SUMMARY", "about", "https://www.foundit.in/career-advice/professional-resume-summary-examples-writing-tips/"),
      ...rolesComplete("FI-EXPERIENCE", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf"),
      present("FI-LOCATION", "location", "location is a search filter.", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf", "Set your city."),
      present("FI-SALARY", "currentCtc", "current salary is shown on the result card and filtered on.", "https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf", "Fill in your current salary.", "warn"),
      { id: "FI-FRESH", item: "fresh", label: "Recently updated", check: { type: "fresh", days: 180 }, level: "warn", why: "foundit says to update at least every six months.", source: "https://www.foundit.in/career-advice/5-tips-to-find-better-jobs-on-monster/", fix: "Review and save your profile." },
      consistent,
    ],
  },
  instahyre: {
    name: "Instahyre", url: "https://www.instahyre.com", category: "job_board", regions: ["india"],
    roleFamilies: { software: "core", data: "core", product: "useful", design: "useful" }, import: ["text"],
    whyItMatters: "Companies come to you: its matcher scores your profile against open roles, so the profile is the application.",
    fields: [
      { key: "headline", label: "Current designation", maxLen: 100, required: true }, { key: "experience", label: "Experience", maxLen: 2000 },
      { key: "skills", label: "Skills", maxItems: 50, required: true }, { key: "location", label: "Location" }, { key: "github", label: "GitHub", maxLen: 200 },
    ],
    rules: [
      present("IH-TITLE", "headline", "the matcher reads your designation.", IHS, "Add your current designation."),
      present("IH-SKILLS", "skills", "matching is skill-based.", IHS, "Add the tools and skills from your resume."),
      evidenced("IH-SKILLS", IHS),
      specific("IH-SKILLS", IHS),
      ...rolesComplete("IH-EXPERIENCE", IHS),
      present("IH-GITHUB", "github", "the matcher is reported to use your GitHub link.", IHS, "Add your GitHub profile URL.", "warn"),
      consistent,
    ],
  },
  cutshort: {
    name: "Cutshort", url: "https://cutshort.io", category: "startup", regions: ["india"],
    roleFamilies: { software: "core", data: "core", product: "core", design: "useful", marketing: "useful" }, import: ["text"],
    whyItMatters: "Skill-based matching to Indian startups, with direct chat to the hiring manager.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 150, required: true }, { key: "about", label: "About", maxLen: 1000 },
      { key: "experience", label: "Experience", maxLen: 2000 }, { key: "skills", label: "Skills", maxItems: 50, required: true }, { key: "location", label: "Location" },
    ],
    rules: [
      present("CS-HEADLINE", "headline", "it's on every match card.", CMP, "Write your role and top 2-3 skills."),
      maxLen("CS-HEADLINE", "headline", CMP),
      roleIn("CS-HEADLINE", "headline", CMP),
      present("CS-SKILLS", "skills", "matching is skill-based.", "https://cutshort.io/hiring-tools-landscape-india", "Add the tools and skills from your resume."),
      evidenced("CS-SKILLS", "https://cutshort.io/hiring-tools-landscape-india"),
      specific("CS-SKILLS", "https://cutshort.io/hiring-tools-landscape-india"),
      ...rolesComplete("CS-EXPERIENCE", CMP),
      consistent,
    ],
  },
  hirist: {
    name: "Hirist", url: "https://www.hirist.tech", category: "job_board", regions: ["india"],
    roleFamilies: { software: "core", data: "core", product: "useful" }, import: ["text"],
    whyItMatters: "A tech-only job board (iimjobs group) with a smaller, targeted candidate pool than Naukri.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 250, required: true }, { key: "experience", label: "Experience", maxLen: 2000 },
      { key: "skills", label: "Skills", maxItems: 50, required: true }, { key: "location", label: "Location", required: true },
    ],
    rules: [
      present("HI-HEADLINE", "headline", "recruiters search titles and skills.", IHS, "Write your role and top 3-5 skills."),
      maxLen("HI-HEADLINE", "headline", IHS),
      roleIn("HI-HEADLINE", "headline", IHS),
      present("HI-SKILLS", "skills", "recruiters search named skills.", IHS, "Add the tools and skills from your resume."),
      evidenced("HI-SKILLS", IHS),
      ...rolesComplete("HI-EXPERIENCE", IHS),
      present("HI-LOCATION", "location", "location is a search filter.", IHS, "Set your city."),
      consistent,
    ],
  },
  internshala: {
    name: "Internshala", url: "https://internshala.com", category: "campus", regions: ["india"], roleFamilies: ALL("useful"), import: ["text"],
    whyItMatters: "India's main internship and fresher board: recruiters filter applicants by skills.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 150, required: true }, { key: "about", label: "About / career objective", maxLen: 500 },
      { key: "experience", label: "Internships and jobs", maxLen: 1000 }, { key: "skills", label: "Skills", maxItems: 50, required: true },
      { key: "portfolio", label: "GitHub / Behance / portfolio links", maxLen: 500 },
    ],
    rules: [
      present("IS-HEADLINE", "headline", "a specific headline beats \"B.Tech student at XYZ\".", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india", "Write the role you want and 2-3 skills."),
      maxLen("IS-HEADLINE", "headline", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india"),
      roleIn("IS-HEADLINE", "headline", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india"),
      present("IS-SKILLS", "skills", "recruiters filter applicants by skills; a missing one hides you.", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india", "Add the exact skills listings ask for that you have."),
      evidenced("IS-SKILLS", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india"),
      present("IS-ABOUT", "about", "a 2-3 line about shows you invested in the profile.", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india", "Write 2-3 specific lines.", "warn"),
      maxLen("IS-ABOUT", "about", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india"),
      present("IS-LINKS", "portfolio", "Internshala has fields for GitHub, Behance and portfolio links.", "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india", "Add your GitHub, Behance or portfolio link.", "warn"),
      { id: "IS-FRESH", item: "fresh", label: "Recently updated", check: { type: "fresh", days: 30 }, level: "warn", why: "profiles not updated for a month are said to rank lower (weak evidence).", source: "https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india", fix: "Refresh your skills and save the profile." },
      consistent,
    ],
  },
  unstop: {
    name: "Unstop", url: "https://unstop.com", category: "campus", regions: ["india"], roleFamilies: ALL("useful"), import: ["text"],
    whyItMatters: "Campus hiring through competitions and assessments: rankings and badges count as much as your CV.",
    fields: [
      { key: "headline", label: "Bio", maxLen: 200, required: true }, { key: "skills", label: "Skills", maxItems: 50 },
      { key: "competitions", label: "Competitions, rankings and badges", maxLen: 1000 }, { key: "experience", label: "Experience", maxLen: 1000 },
    ],
    rules: [
      present("US-BIO", "headline", "recruiters scouting talent read it first.", "https://unstop.com/employers", "Write a short bio: the role you want and your top skills."),
      maxLen("US-BIO", "headline", "https://unstop.com/employers"),
      present("US-PROOF", "competitions", "recruiters judge competition and assessment results, not just claims.", "https://telanganatoday.com/meet-ankit-aggarwal-how-unstop-is-betting-that-competitions-not-resumes-are-the-future-of-hiring", "Enter one competition or assessment in your field and list your rankings.", "warn"),
      present("US-SKILLS", "skills", "profile and CV data are used in screening.", "https://unstop.com/employers", "Add the tools and skills from your resume.", "warn"),
      evidenced("US-SKILLS", "https://unstop.com/employers"),
      consistent,
    ],
  },
  github: {
    name: "GitHub", url: "https://github.com", category: "proof_of_skill", regions: BOTH,
    roleFamilies: { software: "core", data: "core", design: "useful", product: "useful" }, import: ["text"],
    whyItMatters: "Engineering screeners open it to see real code: bio, profile README and pinned repositories are what they see.",
    fields: [
      { key: "headline", label: "Bio", maxLen: 160, required: true }, { key: "about", label: "Profile README", maxLen: 6000 },
      { key: "pinned", label: "Pinned repositories", maxLen: 1000 }, { key: "location", label: "Location" }, { key: "website", label: "Website", maxLen: 200 },
    ],
    rules: [
      present("GH-BIO", "headline", "it sits under your name on every profile view.", GH, "Write one line: your role and what you build."),
      maxLen("GH-BIO", "headline", GH),
      roleIn("GH-BIO", "headline", GH),
      present("GH-README", "about", "a profile README is shown at the top of your profile.", "https://docs.github.com/en/account-and-profile/how-tos/profile-customization/managing-your-profile-readme", "Create a public repo named after your username with a README: who you are, what you build, your best work.", "warn"),
      keywordsEarly("GH-README", "about", 300, "https://www.masaischool.com/resources/github-profile-readme-guide"),
      present("GH-PINNED", "pinned", "up to 6 pinned repos replace \"Popular repositories\": pick the ones you'd discuss in an interview.", GH, "Pin up to 6 repositories with READMEs that match your target role.", "warn"),
      { id: "GH-PINNED", field: "pinned", check: { type: "count", max: 6 }, level: "fail", why: "GitHub pins at most {n} items.", source: GH, fix: "Keep your best {n}." },
    ],
  },
  kaggle: {
    name: "Kaggle", url: "https://www.kaggle.com", category: "proof_of_skill", regions: BOTH, roleFamilies: { data: "core", software: "useful" }, import: ["text"],
    whyItMatters: "Data-science hiring reads Kaggle tiers and medals as proof; Master/Grandmaster is listed as a plus in some senior roles.",
    fields: [
      { key: "headline", label: "Occupation / bio", maxLen: 200, required: true }, { key: "about", label: "Bio", maxLen: 2000 },
      { key: "tier", label: "Tiers (e.g. Notebooks Expert)", maxLen: 200 }, { key: "medals", label: "Best results (medals, ranks)", maxLen: 1000 }, { key: "location", label: "Location" },
    ],
    rules: [
      present("KG-BIO", "headline", "recruiters scan your bio first.", "https://ghost.pin.com/find-data-science-talent-kaggle/", "Write your role and focus area (e.g. NLP, tabular)."),
      maxLen("KG-BIO", "headline", "https://ghost.pin.com/find-data-science-talent-kaggle/"),
      present("KG-TIER", "tier", "tiers (Novice → Grandmaster) are tracked per category and earned with medals.", "https://www.kaggle.com/discussions/getting-started/362240", "Reach Contributor (complete your profile, run a notebook, submit once) and list your tiers.", "warn"),
      present("KG-RESULTS", "medals", "medals and ranks are the evidence recruiters look for.", "https://www.datacamp.com/blog/kaggle-competitions-the-complete-guide", "List your best competition ranks or medalled notebooks.", "warn"),
    ],
  },
  leetcode: {
    name: "LeetCode", url: "https://leetcode.com", category: "proof_of_skill", regions: BOTH, roleFamilies: { software: "core", data: "useful" }, import: ["text"],
    whyItMatters: "Shows interview-style practice; solved count tracks interview performance, though few employers ask for it.",
    fields: [
      { key: "headline", label: "Summary", maxLen: 250, required: true }, { key: "skills", label: "Skills", maxItems: 30 },
      { key: "solved", label: "Problems solved", maxLen: 50 }, { key: "contestRating", label: "Contest rating", maxLen: 50 },
    ],
    rules: [
      present("LC-SUMMARY", "headline", "a profile you share should say who you are.", "https://interviewing.io/blog/how-well-do-leetcode-ratings-predict-interview-performance", "Write your role and the languages you solve in.", "warn"),
      maxLen("LC-SUMMARY", "headline", "https://interviewing.io/blog/how-well-do-leetcode-ratings-predict-interview-performance"),
      present("LC-SOLVED", "solved", "solved count is a reasonable predictor of interview performance (interviewing.io data).", "https://interviewing.io/blog/how-well-do-leetcode-ratings-predict-interview-performance", "Add how many problems you've solved.", "warn"),
    ],
  },
  hackerrank: {
    name: "HackerRank", url: "https://www.hackerrank.com", category: "proof_of_skill", regions: BOTH, roleFamilies: { software: "useful", data: "useful" }, import: ["text"],
    whyItMatters: "Free skill certificates anyone can verify by link; they help most at companies that screen on HackerRank.",
    fields: [
      { key: "headline", label: "Headline", maxLen: 200, required: true }, { key: "skills", label: "Skills", maxItems: 30 },
      { key: "certifications", label: "Certifications", maxLen: 1000 },
    ],
    rules: [
      present("HR-HEADLINE", "headline", "it's the first line on a shared profile.", "https://www.techbloat.com/how-to-add-hackerrank-profile-to-resume.html", "Write your role and main languages.", "warn"),
      maxLen("HR-HEADLINE", "headline", "https://www.techbloat.com/how-to-add-hackerrank-profile-to-resume.html"),
      present("HR-CERT", "certifications", "a passed certification shows on your profile with a verifiable link.", "https://www.hackerrank.com/frequently-asked-questions/badge-vs-certification-whats-the-difference", "Take the certification for your target role and list it.", "warn"),
    ],
  },
  dribbble: {
    name: "Dribbble", url: "https://dribbble.com", category: "portfolio", regions: BOTH, roleFamilies: { design: "core", marketing: "useful", product: "useful" }, import: ["text"],
    whyItMatters: "Hiring teams search designers by specialty, skills and rate; your work availability decides who can reach you.",
    fields: [
      { key: "headline", label: "Bio", maxLen: 300, required: true }, { key: "skills", label: "Skills", maxItems: 16 },
      { key: "availability", label: "Work availability", maxLen: 200 }, { key: "shots", label: "Best shots", maxLen: 1000 },
    ],
    rules: [
      present("DR-BIO", "headline", "hiring managers search terms like \"freelance designer\".", "https://imsky.substack.com/p/tips-for-getting-hired", "Write your specialty and who you design for."),
      maxLen("DR-BIO", "headline", "https://help.dribbble.com/en/articles/11062427-updating-your-work-preferences"),
      roleIn("DR-BIO", "headline", "https://imsky.substack.com/p/tips-for-getting-hired"),
      present("DR-AVAIL", "availability", "recruiters filter by availability, rate and salary: keep it current.", "https://dribbble.com/stories/2020/09/24/new-designer-search", "Set work preferences: freelance and/or full-time (freelance needs an hourly and minimum project rate).", "warn"),
      present("DR-SKILLS", "skills", "you can list up to 16 skills and 3 specialties.", "https://help.dribbble.com/en/articles/11062427-updating-your-work-preferences", "Add the tools and skills from your resume.", "warn"),
      skillCap("DR-SKILLS", "https://help.dribbble.com/en/articles/11062427-updating-your-work-preferences"),
      present("DR-WORK", "shots", "a few strong pieces beat many average ones.", "https://designerly.com/dribbble-freelance-designer/", "List your 3-6 best shots for your target role.", "warn"),
    ],
  },
  behance: {
    name: "Behance", url: "https://www.behance.net", category: "portfolio", regions: BOTH, roleFamilies: { design: "core", marketing: "useful" }, import: ["text"],
    whyItMatters: "Adobe's portfolio network: \"Hire Me\" availability lists you on its Hire page and job board.",
    fields: [
      { key: "headline", label: "Occupation", maxLen: 200, required: true }, { key: "about", label: "About", maxLen: 2000 },
      { key: "availability", label: "Hire Me availability", maxLen: 200 }, { key: "projects", label: "Recent projects", maxLen: 1000 },
    ],
    rules: [
      present("BE-OCCUPATION", "headline", "it's what clients scan on the Hire page.", "https://help.behance.net/hc/en-us/articles/8832406918811-Guide-Hire-Me", "Write your specialty, e.g. \"Brand identity designer\"."),
      roleIn("BE-OCCUPATION", "headline", "https://help.behance.net/hc/en-us/articles/8832406918811-Guide-Hire-Me"),
      present("BE-HIRE", "availability", "with availability set, your profile is also shown on the Hire page.", "https://help.behance.net/hc/en-us/articles/8832406918811-Guide-Hire-Me", "Edit Availability: freelance and/or full-time, with your timeline and category.", "warn"),
      present("BE-PROJECTS", "projects", "keep your latest relevant work on top.", "https://www.behance.net/blog/find-clients-on-behance", "Add 3-6 recent projects that match the work you want.", "warn"),
      present("BE-ABOUT", "about", "fill your profile before applying to jobs.", "https://help.behance.net/hc/en-us/articles/360034476413-Guide-Applying-For-Jobs-On-Behance", "Write a short about: what you design and for whom.", "warn"),
    ],
  },
  upwork: {
    name: "Upwork", url: "https://www.upwork.com", category: "freelance", regions: BOTH,
    roleFamilies: { software: "useful", data: "useful", design: "useful", marketing: "useful", other: "useful" }, import: ["text"],
    whyItMatters: "The largest freelance marketplace: clients search titles and skills and read the first lines of your overview.",
    fields: [
      { key: "headline", label: "Title", maxLen: 70, required: true }, { key: "about", label: "Overview", maxLen: 5000, required: true },
      { key: "skills", label: "Skills", maxItems: 15 }, { key: "hourlyRate", label: "Hourly rate", maxLen: 50 }, { key: "portfolio", label: "Portfolio", maxLen: 1000 },
      { key: "experience", label: "Employment history", maxLen: 2000 },
    ],
    rules: [
      present("UP-TITLE", "headline", "it's the line beside your name in client searches.", "https://gigrank.io/upwork-profile-title", "Write the service you offer, e.g. \"React Native developer for fintech apps\"."),
      maxLen("UP-TITLE", "headline", UP),
      roleIn("UP-TITLE", "headline", "https://gigrank.io/upwork-profile-title"),
      { id: "UP-TITLE-URL", item: "headline", field: "headline", check: { type: "matches", pattern: "https?://|www\\.|\\b[\\w-]+\\.(com|io|in|dev|net|org)\\b", not: true }, level: "fail", why: "titles and overviews can't contain URLs.", source: "https://gigrank.io/upwork-profile-title", fix: "Remove the link; use the Portfolio section." },
      present("UP-OVERVIEW", "about", "clients read it before inviting you.", UP, "Write who you help, with what, and one real result."),
      maxLen("UP-OVERVIEW", "about", UP),
      { id: "UP-OVERVIEW-URL", item: "about", field: "about", check: { type: "matches", pattern: "https?://|www\\.|\\b[\\w-]+\\.(com|io|in|dev|net|org)\\b", not: true }, level: "fail", why: "titles and overviews can't contain URLs.", source: "https://gigrank.io/upwork-profile-title", fix: "Remove the link; use the Portfolio section." },
      keywordsEarly("UP-OVERVIEW", "about", 250, UP),
      proof("UP-OVERVIEW", "about", "https://tryvibeworker.com/blog/upwork-profile-optimization"),
      present("UP-SKILLS", "skills", "clients search by skill.", UP, "Add the skills from Upwork's list that your resume shows."),
      skillCap("UP-SKILLS", UP, "warn"),
      evidenced("UP-SKILLS", UP),
      present("UP-RATE", "hourlyRate", "clients filter by rate.", "https://freelancerank.com/blog/upwork-profile-optimization-guide", "Set an hourly rate.", "warn"),
      present("UP-PORTFOLIO", "portfolio", "portfolio items are the proof clients open.", "https://freelancerank.com/blog/upwork-profile-optimization-guide", "Add 2-3 portfolio items with results.", "warn"),
    ],
  },
} satisfies Record<string, PlatformDef>;

export type PlatformId = keyof typeof REGISTRY;
export const PLATFORMS: Record<PlatformId, PlatformDef> = REGISTRY;
export const PLATFORM_IDS = Object.keys(REGISTRY) as PlatformId[];
export const isPlatform = (id: string): id is PlatformId => Object.hasOwn(REGISTRY, id);
export const fieldSpec = (id: PlatformId, key: string) => PLATFORMS[id].fields.find((f) => f.key === key);

const RANK: Record<Relevance, number> = { core: 0, useful: 1, optional: 2 };
/** Tie-break within a relevance level: where recruiters look first. */
export const CATEGORY_ORDER: Category[] = ["network", "job_board", "startup", "proof_of_skill", "portfolio", "campus", "freelance"];
/** Who a category is for; a known profile outside it makes the platform optional (unknown = no downgrade). */
export type Seeker = { roleFamily?: RoleFamily | null; region?: Region | null; level?: CareerLevel | null; roleTitle?: string | null };
const CATEGORY_GATE: Partial<Record<Category, (s: Seeker) => boolean | null>> = {
  campus: (s) => (s.level ? s.level === "fresher" : null),
  freelance: (s) => (s.roleTitle == null ? null : /\b(freelanc\w*|contract\w*)\b/i.test(s.roleTitle)),
};

/** How much a platform matters for a seeker (anything unknown = the best case). Pure. */
export function relevance(d: PlatformDef, s: Seeker = {}): Relevance {
  if (s.region && !d.regions.includes(s.region)) return "optional";
  if (CATEGORY_GATE[d.category]?.(s) === false) return "optional";
  if (s.roleFamily) return d.roleFamilies[s.roleFamily] ?? "optional";
  return Object.values(d.roleFamilies).includes("core") ? "core" : Object.keys(d.roleFamilies).length ? "useful" : "optional";
}

/** Every platform: core first, then by category (CATEGORY_ORDER), registry order within. Pure. */
export const rankPlatforms = (s: Seeker = {}) =>
  PLATFORM_IDS.map((id) => ({ id, name: PLATFORMS[id].name, url: PLATFORMS[id].url, category: PLATFORMS[id].category, whyItMatters: PLATFORMS[id].whyItMatters, relevance: relevance(PLATFORMS[id], s) }))
    .sort((a, b) => RANK[a.relevance] - RANK[b.relevance] || CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));

/** The entry as the UI renders it: fields, one summary per rule id (its first rule's why, no check params). Pure. */
export function platformView(id: PlatformId) {
  const d = PLATFORMS[id];
  const rules = new Map<string, { id: string; label: string; level: Rule["level"]; why: string; source: string }>();
  for (const r of d.rules) {
    if (rules.has(r.id)) continue;
    const field = [r.field ?? []].flat()[0];
    rules.set(r.id, { id: r.id, label: r.label ?? d.fields.find((f) => f.key === field)?.label ?? r.item ?? r.id, level: r.level, why: r.why, source: r.source });
  }
  return { id, name: d.name, url: d.url, category: d.category, regions: d.regions, roleFamilies: d.roleFamilies, whyItMatters: d.whyItMatters,
    importFormats: d.import, importSteps: d.import.map((format) => ({ format, steps: IMPORT_STEPS[format](d) })), fields: d.fields, rules: [...rules.values()] };
}
