# Platform profiles: LinkedIn, Indeed, Naukri

What recruiters search on each platform and what Primer checks (`src/lib/platform-profiles.ts`). Every check's `why`
cites a rule id below. Evidence: **[O]** official platform help/blog, **[P]** practitioner guides that agree with
official guidance, **[W]** weak (unverified numbers, vendor claims). Researched 2026-12-09.

Primer never scrapes any site. Profiles come from the user's own typing, LinkedIn's "Save to PDF" export, or pasted text.

## How recruiters find people

- **LinkedIn Recruiter / Talent Hub** filters on job titles, locations, skills, companies, schools, industries, keywords,
  seniority and "Open to work"; titles, location, companies, skills and industries take Boolean can/must/doesn't have.
  Keywords are highlighted in the headline card, Summary (About), Experience (header, description, location) and
  Skills. [O] [Talent Hub filters](https://www.linkedin.com/help/linkedin/answer/a149683),
  [Recruiter Boolean](https://www.linkedin.com/help/recruiter/answer/a415295/use-boolean-to-filter-search-results-in-recruiter?lang=en)
- Recruiters search named skills ("Python", "Salesforce"), not "Leadership" or "Communication"; current title + location
  are the most common first filters. [P] [careerflow](https://www.careerflow.ai/blog/how-recruiters-use-linkedin),
  [leonar](https://www.leonar.app/blog/linkedin-recruiter-search-filters/)
- **Naukri Resdex** searches profile fields: resume headline, key skills, designation, summary, current company, total
  experience, current/expected CTC, notice period and location, with Boolean keywords and no synonym expansion. [P]
  [jd2cv](https://jd2cv.uk/blog/naukri-profile-optimization-guide), [gethiredai](https://gethiredai.in/blog/naukri-optimization)
- **Indeed**: employers can only find you (and filter on "Ready to work") when your resume/profile is searchable. [O]
  [Indeed: Ready to work](https://in.indeed.com/career-advice/finding-a-job/ready-to-work),
  [How employers find your application](https://www.indeed.com/career-advice/finding-a-job/how-employers-find-your-application-on-indeed)

## LinkedIn rules

| id | Rule | Evidence |
|---|---|---|
| LI-HEADLINE | Headline up to **220 characters**; put the target title + 2-3 searchable skills in it. | Limit: [P] many testers agree ([howmanywords](https://howmanywords.app/blog/linkedin-character-limits)); LinkedIn Help doesn't publish it. |
| LI-HEADLINE-FRONT | Search cards show ~60-70 characters: the target title belongs at the start. | [W] [lifa.st](https://www.lifa.st/linkedin-character-limit) |
| LI-ABOUT | About up to **2,600 characters**; the first ~300 show before "see more": open with role + proof (a real number) + keywords, end with a call to action. | Limit [P]; Summary text is keyword-highlighted in Recruiter [O]; hook/CTA structure [W] |
| LI-EXPERIENCE | Every role has title, company and dates; titles feed the Job titles filter and seniority; descriptions (up to 2,000 chars) are searched. | [O] Talent Hub filters / keyword highlighting; 2,000 limit [P] |
| LI-SKILLS | Up to **100 skills**; list named, specific tools/skills you can defend; endorsements from 1st-degree connections "increase the likelihood that you'll be discovered". Pin your most relevant skills first. | [O] [Add skills](https://www.linkedin.com/help/linkedin/answer/a549047/add-and-remove-skills-on-your-profile), [Endorsements](https://www.linkedin.com/help/linkedin/answer/a565106) |
| LI-LOCATION | Set a location (city/area); it's one of the first Recruiter filters. | [O] filters; [P] "first filter" |
| LI-OTW | Open to Work: **Recruiters only** (no photo frame, Recruiter users at your current company are blocked but not guaranteed) or **All members** (#OpenToWork frame). Open to work is a Recruiter search filter/spotlight. In India, notice period and expected salary are visible to recruiters only. | [O] [Open to Work](https://www.linkedin.com/help/linkedin/answer/a507508/let-recruiters-know-you-re-open-to-work?lang=en) |
| LI-URL | Custom public profile URL helps recruiters identify you; changeable up to 5 times in 6 months. | [O] [Public profile URL](https://www.linkedin.com/help/linkedin/answer/a542685/manage-your-public-profile-url?lang=en) |
| LI-PHOTO | Members with a photo can get **up to** 21x more profile views. | [O] [Photo visibility](https://www.linkedin.com/help/linkedin/answer/a545557/settings-for-profile-photo-visibility) |
| LI-FEATURED | Featured / recommendations: proof of work for humans who open the profile; no evidence they affect search ranking. | [W] |

## Naukri rules

| id | Rule | Evidence |
|---|---|---|
| NK-HEADLINE | Resume headline **50-250 characters** (editor minimum/maximum); role + years + 3-5 key skills, ~100-120 chars reads best. | [P] [firstdayai](https://firstdayai.in/blog/naukri-resume-headline-examples), [resumegyani](https://resumegyani.in/career-advice/how-to-write-resume-headline-naukri); exact limits not on an official page [W] |
| NK-SKILLS | Key skills: up to ~50; 15-30 specific tools you can be interviewed on; order matters; no soft skills. Recruiter Boolean runs over this field. | [P] [firstdayai limits](https://firstdayai.in/blog/how-many-key-skills-can-you-add-on-naukri/), [jd2cv](https://jd2cv.uk/blog/naukri-profile-optimization-guide) |
| NK-SUMMARY | Profile summary ~1,000 characters max; 50-70 words, 3-4 lines, with keywords. | [P] (quotes Naukri's own guide); limit [W] |
| NK-CTC | Current and expected CTC are Resdex filters: fill both. | [P] |
| NK-NOTICE | Notice period is a hard filter; a blank one can drop you from "≤ 30 days" searches. | [P] |
| NK-LOCATION | Current + preferred locations are filters. | [P] |
| NK-FRESH | Resdex favours recently updated profiles: refresh every 1-2 weeks while searching. | [W] widely repeated, not confirmed by Naukri |
| NK-CONSISTENT | Headline, key skills, summary and the attached resume should use the same role and top skills; current designation is checked against employment history. | [P] |

## Indeed rules

| id | Rule | Evidence |
|---|---|---|
| IN-SEARCHABLE | Only a **searchable** resume can be found by employers or filtered by "Ready to work"; you can switch it any time. | [O] |
| IN-READY | "Ready to work" tells employers you can start now; turn it off instead of writing #readytowork in the summary. Visible to anyone searching (incl. your employer). | [O]; employer-visibility warning [W] |
| IN-TITLE | Desired/most recent job title and skills are what employers search on. | [O] how employers find your application |
| IN-LOCATION | Location used for matching. | [O] |

## Cross-platform

| id | Rule | Evidence |
|---|---|---|
| X-CONSISTENT | Titles, companies and dates must match your resume: mismatches are the first thing a background check or recruiter call catches. | [P] |
| X-KEYWORDS | Use the exact terms recruiters type for the target role (from the job description): no platform expands synonyms reliably. | [O] LinkedIn Boolean; [P] Naukri |
| X-NO-INVENT | Never claim a skill or number your resume can't back: you'll be asked about it. | Primer policy |

## Myths (not checked)

- "Recruiters only see All-Star profiles": no LinkedIn source; completeness helps, keywords decide ranking. [W] [makeuseof](https://www.makeuseof.com/linkedin-myths-you-should-not-believe/)
- "Turn on Creator Mode": removed in 2024; its tools are open to everyone. [O]-reported [socialmediatoday](https://www.socialmediatoday.com/news/linkedins-removing-creator-mode-option/706585/)
- "Open to Work (public) hurts you": opinion only; Primer suggests Recruiters only when employed (privacy, per LinkedIn Help).
- Exact ranking boosts ("updated profiles get 5x calls", "first 5 skills count double"): unverified numbers.

## LinkedIn PDF import

LinkedIn's "Save to PDF" (More → Save to PDF on your own profile) puts a sidebar (Contact, Top Skills, Languages,
Certifications, Honors-Awards, Publications) before the main column (name, headline, location, Summary, Experience,
Education). Primer parses those headings deterministically; grouped roles ("Company / total duration / Title / dates")
and "Page N of M" footers are handled. Only **top skills** appear in the export: add the rest yourself. Leftover text
that isn't in a known section is structured by the model, and only values whose words are in your file are kept.
Parser prior art: [samkit-jain/LinkedIn-Resume-Parser](https://github.com/samkit-jain/LinkedIn-Resume-Parser),
[nathanmota-dev/work-tracker#80](https://github.com/nathanmota-dev/work-tracker/issues/80) (layout notes; no code copied).
