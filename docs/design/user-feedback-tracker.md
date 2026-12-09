# User feedback tracker

Design: [user-feedback-pass.md](user-feedback-pass.md). Status values:

- `todo`: not started.
- `done`: implemented, with tests green.
- `reviewed`: done, plus it passed the oracle code review and a real-browser QA run (1280px and 390px).
- `decision`: waiting on the admin.

Evidence is a test file or a QA note. QA screenshots were taken locally and are not committed.

## Reported issues and features

| ID | Source | Item | Status | Evidence |
|---|---|---|---|---|
| R0 | Process | EGM design review (goldfish reviewers) | reviewed | Ran stages 5 (zoom-out), 6 (comprehension), 7 (critic) and 9 (implementation readiness), plus one re-audit. 7 Blocker and about 39 Major findings were resolved in rev 2 and rev 3. |
| F1 | User | Feed keeps its deck and position after Deeper; Refresh button | reviewed | QA: Deeper → back returned to the same card (desktop 6/22 → 6/22 and 3/23 → 3/23; mobile 4/10 and 4/20). The oracle-review fix (M3) ties each saved deck to its cache key. |
| F2 | User | Shorts-style previous/next card buttons | reviewed | QA: on desktop at the right edge, on mobile above the action rail; J/K keys share the same `step()` code. |
| F3a | User | Thin, single-word cards get a real preview; curated list breadcrumb paths removed | reviewed | `test/unit/resource-stub.test.ts`. QA re-check: no breadcrumb paths, and the source shows the real host. Short repo-name titles (e.g. "langchain") are kept because they now show a description. |
| F3b | User | "Explore later" works: it is the Save button on resource cards and puts the card on the Board | reviewed | QA: the button changes to "On your Board" and the card appears on the Board. |
| F3c | Design | Stub rule for resources: under 8 words of description means the card is hidden | decision | Would hide **77.2% of resources** (5,482 of 7,103), or 74.3% of resources linked to goals. That is past the 40% gate, so the admin needs to decide. See the PR. |
| F4 | User | Report asks for a reason, gives feedback, and goes to admin review (remove from goal / hide everywhere / dismiss / unhide) | reviewed | `test/integration/board.test.ts` (report and admin cases). QA: the dialog requires a reason and the card is removed from the feed. |
| F5 | User | Flow-chart text overlapped other content | reviewed | Root cause was the slide `.chain`: step 6 overflowed into the bullet points and text was clipped. Before/after screenshots at 390, 768 and 1280px. |
| F6 | User | Slideshow loaded slowly | reviewed | Time to the first slide after the data arrives: 520 ms → 93–141 ms; with 4× CPU throttling, about 950 ms → about 510 ms. |
| B1 | User | Board: saved and liked cards have a home | reviewed | `db/029_board.sql`, `test/integration/board.test.ts`. QA: the Saved and Liked filters work. |
| B2 | User | Board: notes (autosaved), comments and free notes | reviewed | QA: the note shows a "Saved" status, and comments can be added and deleted. The oracle-review fix (M4) makes saves run in order and ignores stale responses. |
| B3 | User | Board: To explore / In progress / Done columns with drag or a status select | reviewed | QA: changing the status moves the card, and empty columns show a hint. |
| J1 | User | Jobs opens on Search | reviewed | QA. The dashboard and e2e links now point to `?tab=tracker`. |
| J2 | User | Find openings runs the in-app search | reviewed | `test/integration/jobsearch-filters.test.ts` covers dedupe, the unique index and concurrent creates. |
| J3 | User | Posted-date filter and Newest sort | reviewed | `test/integration/jobsearch-filters.test.ts` covers `postedWithin`, `undated` and `sort=newest`. |
| M1 | User | Mock interview scores start at 0 | reviewed | `test/unit/stories-mocks.test.ts`. The confident cutoff is now 76, which means the same as the old 70. QA: the 0-5 scale is explained in the UI. |
| G1 | User | Minutes per day shows "100", not "0100" | reviewed | QA: after clearing the field and typing 100, it shows `100`. The same fix covers the number input in the simulations. |
| S1 | User | Stories intro explains how to frame a story | reviewed | QA: the intro panel stays collapsed after a reload, and every field has a hint. |
| P1 | User | Profiles made easy to follow | reviewed | QA: platforms are grouped Core / Useful / Optional, there is a 1-2-3 stepper, and the "set your role" message links to settings. |
| H1 | GitHub #2 | An empty `ANTHROPIC_BASE_URL` crashed the app and worker | reviewed | `test/unit/env-clean.test.ts` fails if the `env-clean` import is removed. |
| H2 | GitHub #3 | `.env` changes need the container recreated | done | README and `.env.example`. |
| Q1 | Process | First-time-user QA pass (18 findings, then a re-check) | reviewed | See the Q rows below. |
| R1 | Process | Oracle code review (4 Major, 7 Minor), fixes, full test suite, build | reviewed | Suite: 73 files, 644 tests. `tsc` is clean and `next build` succeeds. |

## QA findings (Q1)

| ID | Finding | Status |
|---|---|---|
| Q1 | Board filter chips were hidden on desktop (a Jobs CSS rule hid them) | reviewed |
| Q2 | Flipping quickly marked cards as skipped and hid them for good, so the feed ran dry. Skip is now only a ranking signal. | reviewed |
| Q3 / Q12 | Breadcrumb paths in descriptions, and "Curated list" shown as the source | reviewed |
| Q4 | /learn waiting state: jargon, a spinner that never stops, a slideshow of only the title | reviewed |
| Q5 | Empty "1." bullet in the takeaways | reviewed |
| Q6 | Invite code labelled optional but actually required | reviewed |
| Q7 / Q8 | Nav wrapped onto two lines on mobile and desktop | reviewed |
| Q9 | Job search running state: "last run never", a spinner with no end, an empty links box | done (shows a "taking longer than usual" message after 90 s) |
| Q10 | Setup jargon shown to regular users in Jobs | reviewed |
| Q11 | A Wikipedia title cut off mid-sentence | todo (content quality from the source, not in this PR's scope) |
| Q13 | Empty Board columns gave no hint | reviewed |
| Q14 / Q15 | Console 404s on Trends and Resume; duplicate "set role" message | reviewed |
| Q16 | Mock score scale not explained | reviewed |
| Q17 | Profiles grouping and "set role" link | reviewed |
| Q18 | Caption under the slides misaligned | done |
| Q19 | Description began mid-sentence after the title was stripped | done (`stripBreadcrumb` only removes a title followed by a separator; unit test) |
| Q20 | Space before a colon in takeaways ("analysis : …") | done (`clean()` removes it; unit test) |
| Oracle m1–m7 | Item–goal checks, hidden board entries, report dialog Escape, the confident cutoff, dedupe overwriting a search, unsafe URLs in links, transaction cleanup | done |
