# Job filters, help, and clarity tracker

Design: [job-filters-clarity.md](job-filters-clarity.md). Branch: `feat/job-filters-clarity`. The work is uncommitted in the worktree; nothing has been pushed.

Status values:

- `todo`: not started.
- `doing`: in progress.
- `done`: implemented, with its tests green.
- `reviewed`: done, plus it passed the oracle review and browser QA.

**Paused 2026-12-10. Resume with "Next steps" below.**

## This PR (filters, help, clarity)

| ID | Item | Status | Evidence |
|---|---|---|---|
| R0 | EGM goldfish review of the design | reviewed | 3 reviewers (comprehension, critic, readiness) plus 1 re-audit; 6 Blockers and about 18 Majors resolved, giving rev 3 |
| X1 | Listing facets: salary parser (salary field, then the description), work mode, seniority, years of experience, job type | done | `test/unit/job-facets.test.ts` (60 tests). Salary coverage went from 5.1% to 22.2% |
| X2 | Results API: filters, hidden counts, per-facet counts, 300 limit applied after filtering, cache | done | `test/integration/jobsearch-filters.test.ts`. Warm responses take 25–35 ms (233 ms cold) |
| X3 | Filter bar UI: chips and popovers, salary range, active pills, Clear all, filters kept in the URL, phone filter sheet | done | Screenshots in `/tmp/primer-filters/v2-*.png`. All 6 chips fit at 1280px; Sort moved to the results line |
| X4 | Match cards show salary, work mode, seniority and job type pills | done | Same screenshots |
| H1 | ⓘ InfoTip component and the typed help registry (`src/lib/help.ts`) | done | `test/unit/help.test.ts`; a tip id that doesn't exist fails `tsc` |
| H2 | "How to use this page" guide on all 14 pages (it opens by itself only on Learn and Jobs) | done | Not yet checked in a browser, except on Jobs |
| H3 | ⓘ buttons on the non-obvious controls, including Jobs and the Settings AI engine section | done | |
| C1 | Layout audit (`npm run audit:layout`) | done | 78 page views across 390, 768, 900 and 1280px with 0 failures. Two real overlaps fixed: the fit number sat under its ring, and the resume footer sat under the toolbar |
| C2 | First-glance review: a goldfish reviewer looks at every page's screenshots | todo | Interrupted. Re-run it on `/tmp/primer-audit/*.png` (regenerate them with `npm run audit:layout` if `/tmp` was cleared) |
| R1 | Full checks: `tsc`, the full test suite and `next build` | done | 2026-12-12, uncommitted tree on feat/job-filters-clarity: `npm run typecheck` exit 0 (clean); `npm test` exit 0 (Test Files 75 passed, Tests 721 passed); `npm run build` exit 0 (Compiled successfully, 15/15 static pages) |
| R2 | Oracle code review of the branch, then fix its findings | todo | |
| R3 | Browser QA as a first-time user at 390px and 1280px | todo | |
| R4 | Commit, push, open the PR | todo | |
| R5 | Goldfish review of the PR, fix until clean, then rebase-merge (the owner has authorized the merge) | todo | |

## Queued features (separate branches, EGM each)

| ID | Item | Status | Notes |
|---|---|---|---|
| RS1 | Research what gets resumes shortlisted at top companies (Google, Amazon, Anthropic, OpenAI and similar) | todo | Use public sources: company career and interview guides (e.g. Google's "accomplished X as measured by Y by doing Z"), published recruiter and eye-tracking studies, ATS vendor documentation, and recruiter write-ups. LinkedIn profiles can't be scraped because its terms forbid it. Record every rule with its source. |
| RS2 | Multi-metric "shortlist score" for resumes, going beyond an ATS score, with suggestions for improving it | todo | Candidate dimensions: ATS parseability, keyword match to the job, quantified impact, action and ownership verbs, scope and seniority signals, clarity and brevity, structure, one-page and recency, and evidence for each skill claimed. A deterministic score where possible, with LLM feedback that only uses facts from the resume. Design it with EGM, then review, QA, PR, goldfish review and merge. |
| UX1 | Expert product-designer review of the whole site: cards, sections, modals, popups, empty states and consistency | todo | Run it last, after RS2. Fix every finding, then run the layout audit and QA, open a PR, get a goldfish review and merge. |

## Next steps (in order)

1. Start the database with `docker compose start db`. It was stopped.
2. C2: run the first-glance review and fix its findings.
3. R1–R5: checks, oracle review, QA, PR, goldfish PR review, merge.
4. RS1 and RS2: resume shortlist score, on a new branch with EGM.
5. UX1: the final product-design review.
