# Primer: getting people hired (strategy v4)

North star: **offers accepted per active user**, not minutes in app or cards seen.
Every feature must move a user closer to an interview, a pass, or a better offer. Evidence ratings: [P] primary research/official, [V] vendor data, [W] weak. Sources are in the research brief (Dec 2026).

## What the evidence says (the parts that change the product)

| Finding | Evidence | Product consequence |
|---|---|---|
| ~200 applications per hire; only ~8% pass the first screen; inbound conversion keeps falling as AI auto-apply floods employers | Gem 2025 [V], LinkedIn 11k applications/min [P-ish] | Volume is a losing strategy. Primer optimises **fewer, better, earlier** applications. No auto-apply. |
| Referrals hire at ~11x inbound, recruiter-sourced ~8x, employee connections 3.6x | Gem 2026 [V], LinkedIn EGRI 2026 [P], Burks et al. QJE 2015 [P] | **Warm channels are the #1 lever** and Primer has none. |
| "75% of resumes are rejected by ATS" is a 2012 sales myth. ATS are search databases + knock-out questions; recruiters filter by skills (76%) and title (55%) | OneTwoResume fact-check, HBS Hidden Workers [P], Jobscan survey [V] | No fake "ATS score". Show **parse-safety**, **knock-out risks** and **recruiter-search keywords** honestly. |
| Recruiters skim ~7.4 s: current title/company, previous, dates, education; single column wins | Ladders eye-tracking 2018 [V] | A **7-second preview** of the resume's top third; single-column templates only. |
| Two pages preferred for mid/senior (2.6-2.9x), one page fine for freshers | ResumeGo 2018 [V] | Length guidance by level, not a universal one-page rule. |
| Structured interviews are the best single predictor (.42); unstructured .19 | Sackett et al. 2022 [P] | Practice against **rubrics** the way structured interviews score. |
| Amazon: 2-3 behavioral questions per Leadership Principle, STAR with metrics, failures expected; Bar Raiser veto | amazon.jobs official [P] | A **story bank** mapped to competencies is required, not optional. |
| Top post-interview rejection reasons: no company knowledge 47%, no specific examples 33%, rambling 29% | recruiter survey [W] | **Company brief**, "tell me about yourself" and "why us" builders, concise STAR delivery. |
| Mock interviews: ~2x pass rate after 3-5 mocks; coaching that teaches structure helps (r .09-.25) | interviewing.io [V], Maurer et al. 2008 [P] | **Rubric-scored mock interviews** are the core practice loop (min 3-5 per target). |
| Practice testing and spaced practice are the only "high utility" study techniques; rereading/summarising are "low" | Dunlosky et al. 2013 [P] | The feed for a job goal must be **practice-first**: questions before explanations. |
| Negotiating adds ~$5k; 53% report lowball offers | Marks & Harold 2011 [P], Greenhouse [V] | A **negotiation module** with scripts. |
| Ghosting 61-63%; 46% abandon tedious applications; 47% pause from overwhelm | Greenhouse [V], Indeed/YouGov 2026 [P] | Follow-up nudges, pipeline stats, normalise rejection; respect energy. |
| India: Naukri Resdex filters on CTC/notice/skills fields; 1/3 of postings want immediate joiners; service-company aptitude tests (TCS NQT, Infosys) eliminate early; recruiter scams | blogs [W], foundit [P-ish], news | **India mode**: profile-field checklist, notice-period strategy, aptitude practice for freshers, scam checks. |

## Honest audit of Primer today

**Keeps (aligned with evidence)**
- Interview prep built from the job description and the user's own resume; questions are private.
- Honest resume tailoring: never invents experience; `[add metric]` instead of made-up numbers (competitors Teal/Careerflow are criticised for the opposite).
- Retrieval practice already exists: quizzes, tests, Got it / Not yet, spaced review.
- Quality-first job search and an assistant that prepares but never auto-submits.
- Tracker with follow-ups and interview dates.

**Wrong or weak for getting hired**
1. **The feed is learning-first, not hiring-first.** For a job goal it still serves generic Wikipedia/arXiv/HN cards. Reading is low-utility; interviews test recall and explanation. Job-goal sessions must be built from *what this role at this level is asked*, question first.
2. **"Fit score" and keyword match risk looking like the fake ATS score.** Relabel as "recruiter search match" and add parse-safety and knock-out checks.
3. **No warm channels.** Nothing helps users find a referral or write to a hiring manager: the single biggest lever is missing.
4. **Behavioral prep is thin.** One live run produced 1 behavioral question in 16, and outlines like "Prepare a story about...". No story bank.
5. **No company research brief, "tell me about yourself", or "why us".** These map to the #1 rejection reason.
6. **No real mock interview.** Open questions are only self-rated. Nothing scores answers against a rubric or pushes follow-ups.
7. **No level or role model.** A fresher (aptitude, DSA, fundamentals, projects) and a staff engineer (system design, scope, leadership) get the same treatment; non-tech roles (sales, marketing, ops, PM, design) are unsupported.
8. **No negotiation help**, no India mode.

## Roadmap

**P0: the hire loop (build now)**
1. **Career profile**: target role family, level (fresher / mid / senior / staff+ / manager), region (India / global), target companies. Every other feature reads it.
2. **Role x level interview blueprint**: for the profile, the rounds to expect and what each is scored on (e.g. fresher SWE in India: aptitude, coding, CS fundamentals, projects, HR; senior SWE: coding, system design, behavioral/leadership; PM: product sense, execution, metrics, behavioral; sales: discovery, objection handling, role play). Drives topics, questions and tests.
3. **Interview-first feed for job and interview goals**: each topic block = question card first (think, answer, reveal what good looks like), then the concept card that explains it, then a drill; reading cards only when they fill a gap.
4. **Story bank**: 8-12 STAR stories built from the resume and user input, tagged to competencies (ownership, conflict, failure, leadership, impact...), reused in behavioral answers and resume bullets.
5. **Mock interview with rubric scoring**: text (voice later) mock by round type; the worker scores each answer against a structured rubric (structure, specifics, metrics, relevance, communication) with one follow-up question; history shows progress across 3-5 mocks.
6. **Company brief + "tell me about yourself" + "why us"** per application, grounded in public company info and the user's resume.
7. **Honest resume checks**: parse-safety (single column, no tables/images), 7-second preview, length by level, India/global norms (photo, DOB, CTC), knock-out risks; rename fit score to "recruiter search match" with an explanation.

**P1**
8. Warm channels: contacts per company (from the user's own network notes), referral request and hiring-manager outreach drafts (personalised, short), tracked in the application timeline.
9. Application quality gate: fresh postings (< 96 h) highlighted, daily application cap with a "pick your best 3-5 today" view, fit threshold.
10. Aptitude practice for freshers (quant, logical, verbal) and role tracks for non-tech roles.
11. Negotiation module: when and how to counter, scripts, offer comparison.

**P2**
12. India mode extras: Naukri profile checklist (CTC, notice, skills), scam-recruiter checklist.
13. Gmail status detection (interview invites, rejections).
14. Search health: weekly pipeline stats, ghosting-aware follow-ups, encouragement grounded in data (one bad interview is noise).

**Never**: auto-apply bots, live interview "copilots" that answer for the user during real interviews, fake ATS scores, invented resume content.
