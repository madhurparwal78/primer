# Platform profiles

What recruiters search on each platform and what Primer checks. Every check's `why` cites a rule id below. Evidence:
**[O]** official platform help/blog, **[P]** practitioner guides that agree with official guidance, **[W]** weak
(unverified numbers, vendor claims, or our own limit where the site publishes none). Researched 2026-12-09.

## The registry

`src/lib/platforms.ts` is one typed list of platforms. Each entry has `name`, `url`, `category` (network | job_board |
startup | campus | proof_of_skill | portfolio | freelance), `regions`, `roleFamilies` (core/useful per role family),
`fields` (key, label, maxLen/minLen/maxItems, required), `rules`, `import` (`text`, `linkedin-pdf`) and `whyItMatters`.
Field keys headline, about, experience, skills, location and openToWork are profile columns; any other key is an extra.

Each rule is `{id, item?, label?, field, when?, check, level, why, source, fix}` with `check` from one generic set:
`present` (all/any fields, or keys on every list item), `minLen`, `maxLen` (per item with `key`), `count`, `keywords`
(role title / any target term before `within` / every target skill the resume shows), `metric`, `specific` (no soft
skills), `matches` (regex, `not`), `fresh` (days) and `consistent` (with the resume). Rules sharing an item form one
check; the first failing rule sets its status; an item whose rules all skip is left out. Limits default to the field's.
Rewrites use the same field limits and labels; pasted text is read by the entry's field labels; PDF upload is accepted
only where `import` has `linkedin-pdf`. Adding a platform = adding an entry (and its rules here: a test enforces it).

`GET /api/platforms?roleFamily&region` ranks every entry: core → useful → optional (a region the platform doesn't
serve is optional; without a role family, an entry's best level counts). The query overrides the career profile.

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
| IN-TITLE, IN-SUMMARY, IN-EXPERIENCE, IN-SKILLS | Desired/most recent job title and skills are what employers search on. | [O] how employers find your application |
| IN-LOCATION | Location used for matching. | [O] |

## Cross-platform

| id | Rule | Evidence |
|---|---|---|
| X-CONSISTENT | Titles, companies and dates must match your resume: mismatches are the first thing a background check or recruiter call catches. | [P] |
| X-KEYWORDS | Use the exact terms recruiters type for the target role (from the job description): no platform expands synonyms reliably. | [O] LinkedIn Boolean; [P] Naukri |
| X-NO-INVENT | Never claim a skill or number your resume can't back: you'll be asked about it. | Primer policy |

## Glassdoor, startups and India boards

| id | Rule | Evidence |
|---|---|---|
| GD-VISIBLE | Glassdoor profiles are hidden from employers until you upload a resume and turn on "Hiring employers can find you"; add your current employer to hide it from them. | [O] [Who can view my profile](https://help.glassdoor.com/s/article/Who-can-view-my-Glassdoor-profile?language=en_US), [Glassdoor Recruiter](https://help.glassdoor.com/s/article/glassdoor-recruiter-getting-started?language=en_US), [Resume upload](https://help.glassdoor.com/s/article/Resume-Upload-and-Management?language=en_US) |
| GD-TITLE, GD-EXPERIENCE, GD-SKILLS, GD-LOCATION | Title, experience, skills and location are what employers search; limits are ours. | [O] Glassdoor Recruiter; limits [W] |
| WF-LOOKING | Wellfound: the "Looking for" line is the first thing a recruiter sees on your candidate card. | [O] [Wellfound Support](https://help.wellfound.com/article/760-how-can-i-make-my-profile-stand-out) |
| WF-HEADLINE | Role, specialty, one proof point. | [P] [underdog.io](https://underdog.io/blog/your-profile-gets-6-seconds-before-your-cv-what-to-put-in-it) |
| WF-COMPLETE, WF-EXPERIENCE, WF-SKILLS | A complete profile (bio with numbers, roles, skills) maximises discoverability in matching. | [O] Wellfound Support, [blog](https://wellfound.com/blog/how-to-make-your-wellfound-profile-stand-out-to-recruiters) |
| YC-ONELINER, YC-PROJECTS, YC-NEXT, YC-ABOUT, YC-EXPERIENCE | Work at a Startup: one profile seen by every hiring YC company; one concrete line, two best projects with links, what you want next. | [O] [workatastartup.com](https://www.workatastartup.com/); [P] [applygoat](https://applygoat.com/blogs/y-combinator-work-at-a-startup-review-how-to-actually-get-seen-in-2026) |
| FI-TITLE, FI-SKILLS | foundit (Monster India) recruiters can search only key skills, title + key skills, or resume title; a "primary skill" filter exists. | [O] [Monster India recruiter manual](https://media.foundit.in/v2/recruiter/2.1/MI_User_Manual.pdf), [headline advice](https://www.foundit.in/career-advice/profile-headline/) |
| FI-SUMMARY, FI-SALARY, FI-LOCATION, FI-EXPERIENCE | Result cards show title, key skills, education, companies, salary, experience; quantify achievements. | [O] manual, [summary tips](https://www.foundit.in/career-advice/professional-resume-summary-examples-writing-tips/) |
| FI-FRESH | Update at least every six months. | [O] [foundit tips](https://www.foundit.in/career-advice/5-tips-to-find-better-jobs-on-monster/); [W] [resumegrade](https://resumegrade.ai/blog/foundit-monster-india-profile-ranking-resume-tips) |
| IH-TITLE, IH-SKILLS, IH-EXPERIENCE, IH-GITHUB | Instahyre: companies come to you; the matcher scores your profile (reportedly including your GitHub link). | [P] [resumegrade](https://resumegrade.ai/blog/instahyre-hirist-tech-jobs-india), [W] GitHub use |
| CS-HEADLINE, CS-SKILLS, CS-EXPERIENCE | Cutshort: skill-based matching to startups, direct chat with hiring managers. | [P] [unboxcareer](https://unboxcareer.com/blog/instahyre-vs-cutshort-vs-hirist-india), [W] [Cutshort's own landscape](https://cutshort.io/hiring-tools-landscape-india) |
| HI-HEADLINE, HI-SKILLS, HI-EXPERIENCE, HI-LOCATION | Hirist: tech-only board of the iimjobs group; you search and apply. | [P] resumegrade, unboxcareer |
| IS-SKILLS, IS-HEADLINE, IS-ABOUT, IS-LINKS | Internshala: recruiters filter applicants by skills; specific headline; 2-3 line about; GitHub/Behance/portfolio fields. | [P] [resumegrade](https://resumegrade.ai/blog/internshala-resume-profile-shortlist-tips-india), [Internshala blog](https://internshala.com/blog/internshala-for-internships/) |
| IS-FRESH | Profiles idle for a month are said to rank lower. | [W] |
| US-BIO, US-PROOF, US-SKILLS | Unstop: screening uses assessments, competitions, profile and CV data. | [O] [Unstop employers](https://unstop.com/employers); [P] [Telangana Today](https://telanganatoday.com/meet-ankit-aggarwal-how-unstop-is-betting-that-competitions-not-resumes-are-the-future-of-hiring) |

## Proof of skill, portfolios, freelance

| id | Rule | Evidence |
|---|---|---|
| GH-BIO | GitHub bio up to **160 characters**. | [O] [Personalize your profile](https://docs.github.com/en/account-and-profile/tutorials/personalize-your-profile) |
| GH-README | A public repo named after your username with a README shows at the top of your profile. | [O] [Profile README](https://docs.github.com/en/account-and-profile/how-tos/profile-customization/managing-your-profile-readme); keyword-early [W] |
| GH-PINNED | Pin up to **6** repos/gists; they replace "Popular repositories". | [O] Personalize your profile |
| KG-TIER, KG-RESULTS, KG-BIO | Kaggle tiers (Novice → Grandmaster) per category, earned with medals; some senior roles list Master/Grandmaster. | [P] [Kaggle discussion](https://www.kaggle.com/discussions/getting-started/362240), [DataCamp](https://www.datacamp.com/blog/kaggle-competitions-the-complete-guide), [pin.com](https://ghost.pin.com/find-data-science-talent-kaggle/) |
| LC-SOLVED, LC-SUMMARY | Solved count is a reasonable proxy for interview performance; few employers ask for a contest rating. | [P] [interviewing.io data](https://interviewing.io/blog/how-well-do-leetcode-ratings-predict-interview-performance) |
| HR-CERT, HR-HEADLINE | HackerRank certifications show on your profile with a verifiable link; most useful where companies screen on HackerRank. | [O] [badge vs certification](https://www.hackerrank.com/frequently-asked-questions/badge-vs-certification-whats-the-difference); [P] [techbloat](https://www.techbloat.com/how-to-add-hackerrank-profile-to-resume.html) |
| DR-AVAIL, DR-SKILLS | Dribbble: freelance and/or full-time preferences (freelance needs rates); up to 3 specialties and **16 skills**; recruiters filter by rate/salary. | [O] [Work preferences](https://help.dribbble.com/en/articles/11062427-updating-your-work-preferences), [designer search](https://dribbble.com/stories/2020/09/24/new-designer-search) |
| DR-BIO, DR-WORK | Searchable specialty words; a few strong shots beat many. | [P] [imsky](https://imsky.substack.com/p/tips-for-getting-hired), [designerly](https://designerly.com/dribbble-freelance-designer/); bio limit ours [W] |
| BE-HIRE, BE-OCCUPATION | Behance "Hire Me" availability also lists you on the Hire page. | [O] [Guide: Hire Me](https://help.behance.net/hc/en-us/articles/8832406918811-Guide-Hire-Me) |
| BE-PROJECTS, BE-ABOUT | Keep recent relevant work up; fill the profile before applying. | [O] [find clients](https://www.behance.net/blog/find-clients-on-behance), [applying for jobs](https://help.behance.net/hc/en-us/articles/360034476413-Guide-Applying-For-Jobs-On-Behance) |
| UP-TITLE | Upwork title ~**70 characters** (sources say 50-80), service first. | [P] [gigrank](https://gigrank.io/upwork-profile-title), [snipework](https://snipework.com/blog/upwork-character-limits-2026) |
| UP-OVERVIEW | Overview up to **5,000 characters**; ~250 show before "more". | [P] snipework, [vibeworker](https://tryvibeworker.com/blog/upwork-profile-optimization) |
| UP-TITLE-URL, UP-OVERVIEW-URL | No URLs in title or overview. | [P] gigrank |
| UP-SKILLS | Up to 15 skills (one 2026 source says 20: over-limit only warns). | [P]/[W] snipework, vibeworker |
| UP-RATE, UP-PORTFOLIO | Rate and portfolio items are what clients filter on and open. | [P] [freelancerank](https://freelancerank.com/blog/upwork-profile-optimization-guide) |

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
