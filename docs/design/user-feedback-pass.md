# User feedback pass: feed, jobs, board, profiles

Status: rev 3. EGM goldfish review run (stages 5, 6, 7 and 9, plus one re-audit). Reports are in the PR description. Tracker: [user-feedback-tracker.md](user-feedback-tracker.md).

Primer is a self-hosted learning and job-prep app: Next.js 16, Postgres, and a background worker that calls an LLM.

- A user picks a **goal**. Research collects **content items** for it and serves them as a vertical, swipeable **feed** of cards.
- Each card has an action **rail** on the right:
  - Like and Save;
  - **Deeper**, which opens `/learn/[itemId]`, a full article with a slide player;
  - More, which holds Open original and Report.
- Other sections: Resume, Profiles (job-platform profiles), Jobs (search, matches, application tracker), Trends, Stories (interview stories), Mock interview and Settings.
- One user is the instance **admin**: `users.role = 'owner'`, checked server-side. "User" below means the signed-in person and the rows they own.

## Problem

A user who tested every section reported 17 problems:

- The feed loses its place whenever you leave it, and there are no visible controls to move through it.
- Some cards are nearly empty. One showed only the word "Austin".
- "Explore later" and Report do nothing useful.
- Saved and liked cards have nowhere to go.
- The slide player is slow, and flow-chart text overlaps other content.
- Jobs opens on the tracker, "Find openings" sends you to other sites, and there is no posting-date filter.
- Mock scores start at 1.
- The minutes field shows "0100".
- Stories and Profiles are hard to understand.

GitHub issue #2: the app and worker crash when `ANTHROPIC_BASE_URL` is empty. Issue #3: `docker compose restart` does not apply `.env` changes. The admin wants every section to be clear to a first-time user.

## Goals

1. The feed keeps your deck and position until you ask for new cards or the deck is 6 hours old. You can move through it with visible controls on every device.
2. Every visible control does something useful.
3. Every card shown has enough to learn from. Resource cards with too little are not shown.
4. Saved cards live on a **Board**, a to-do style list where the user can track status, write a note and add comments. Liked cards are listed there too.
5. Jobs opens on search. Find openings runs inside the app. Matches can be filtered and sorted by posting date.
6. Profiles, Stories and the goal form can be used without reading docs.
7. Issue #2 no longer crashes the app, and issue #3 is documented.

Non-goals: real-time collaboration, rich-text or canvas editing, automatic moderation.

## Current behaviour (verified in code)

- **Feed reload.**
  - `src/app/goals/[id]/feed/page.tsx` refetches the deck every time the page mounts.
  - `getFeed` (`src/lib/feed.ts`) leaves out items the user has `view`ed, `skip`ped or `report`ed in this goal.
  - Deeper posts a `view`, so coming back from an article builds a new deck.
- **Resource cards** (`type = "resource"`, from curated lists).
  - The card hides `about` and `summary`, so it can show only a title.
  - "Explore later" is a static label.
  - `isStub` is true only when an item has no `about`, `learn` or key points, and its summary has fewer than 4 words or equals the title.
- **Report** inserts a `report` interaction, which takes the card out of the reporter's feed in that goal. There is no reason, no feedback and no review.
- **Interactions** are stored per (user, goal, item).
  - Liked is the latest of `like`/`unlike`; saved is the latest of `save`/`unsave`.
  - No page lists liked or saved items.
- **Jobs.**
  - `/jobs` opens on the tracker.
  - "Find openings" builds links to external job boards.
  - Saved searches are capped at `MAX_SEARCHES = 20` (`src/lib/jobsearch/api.ts`).
  - Applications have no location field.
  - Results sort by score, then `posted_at`.
- **Mock.**
  - `clamp` limits the five dimension scores and relevance to 1-5.
  - `totalOf = round((sum - 5) / 20 * 100)` (`src/lib/mock.ts`).
  - A total of 70 or more counts as confident. Relevance of 2 or less caps the dimensions as off-topic.
- **Goal form.** The minutes input (`type=number`) stores `Number(value)`, so a typed leading zero stays in the field.
- **#2.**
  - `config.ts` already maps an empty `ANTHROPIC_BASE_URL` to undefined.
  - But `createAnthropic()` in `@ai-sdk/anthropic` reads `process.env.ANTHROPIC_BASE_URL` itself and throws on `""`.
  - It throws even for the default instance, which is built when the module is imported.

## Design

### Feed

**F1. Session continuity and Refresh.**

- The loaded deck is stored in `sessionStorage` under `primer:feed:<goalId>:<filter>`, where `<filter>` is the URL's `topic`, `fresh` and `review` parameters.
- The entry holds:
  - the cards;
  - the current index;
  - the per-card answer and progress memory (quiz picks, lesson step);
  - `savedAt`.
- On mount, an entry less than 6 hours old is restored: the page scrolls to the saved index and does not fetch.
- Like and save toggles update the cached card. Reporting a card removes it from the cached deck.
- A **Refresh** button in the feed header clears the entry and refetches. "Review again" and "Open full feed" also clear it.
- No server change is needed.
- *Alternatives considered:*
  - Not posting `view` on Deeper. Rejected: viewed cards should still drop out of future decks.
  - A server-side session table. Rejected: it adds a table for state that only matters inside one tab.

**F2. Shorts-style navigation.**

- Previous and Next round buttons (chevrons) move exactly one card, using the same code as the J/K keys. They are disabled at the ends.
- Placement:
  - at 768px and wider, vertically centred at the right edge of the viewport, outside the card, as on YouTube Shorts desktop;
  - below 768px, the top two buttons of the action rail, so phones get them too.
- The buttons have `aria-label`s. The `n / total` counter stays.

**F3. Resource cards.**

- **(a) Preview.** A resource card shows:
  - the title;
  - the first two sentences of the longer of `about` and `summary`, ignoring text equal to the title or prefixed "Curated list:";
  - `learn` as "What you'll get";
  - up to 3 key points;
  - the source.
- **(b) Stub rule.**
  - A resource is a stub when its description has fewer than 8 words, whatever its other fields. The description is `about` or `summary`, with "Curated list:" and the title's words removed.
  - The rule for other card types does not change.
  - Before shipping, count the affected resources on the local DB and record the number in the tracker. If more than 40% of resources would be hidden, stop and ask the admin.
- **(c) Explore later.** On resource cards the Save button is labelled **Explore later**, and its pressed label is "On your Board". It is the same `save` interaction, so there is one source of truth.

**F4. Report with a reason.**

- Report opens a dialog. The user picks a reason (`wrong`, `broken_link`, `off_topic`, `thin`, `other`) and can add a note of up to 500 characters.
- `POST /api/reports {goalId, itemId, reason, note}` does both of these in one transaction:
  - inserts the `report` interaction, which still hides the card in that goal;
  - upserts `item_reports` (one row per user and item).
- The `report` kind is removed from `/api/interactions`, so every report carries a reason.
- After submitting, the user sees "Reported. You won't see this card again."
- **Admin review.** Settings gains a **Reported cards** section, admin only (the API returns 403 via `ownerOnly()` otherwise).
  - It lists open reports grouped by item: title, link, reasons with counts, notes and goals.
  - Actions:
    - **Remove from goal(s):** deletes the reported `goal_items` rows and resolves the reports.
    - **Hide everywhere:** sets `content_items.hidden_at` and resolves the reports.
    - **Dismiss:** resolves the reports and changes nothing else.
    - **Unhide:** clears `hidden_at`. It appears in a "Hidden cards" list.
- **Admin API:** `GET /api/admin/reports` returns `{open: [...], hidden: [...]}`. `POST /api/admin/reports/[itemId] {action: "remove"|"hide"|"dismiss"|"unhide"}`. Both are admin only.
- Items with `hidden_at` set are excluded from:
  - `getFeed`;
  - the board list;
  - quiz selection;
  - the item page and deepdive route, which return 404 "This card was removed".
- *Alternative considered:* auto-hiding an item after 2 users report it. Rejected: on a 2-3 user instance that is a majority vote with no review, and `off_topic` only applies to one goal.

**F5. Flow-chart text overlap.**

- Reproduce first at 390, 768 and 1280px, with 6 steps of 80+ characters each, in:
  - the feed `.flowchart`;
  - the flow dialog `.flow`;
  - the slide `.chain`.
- Acceptance:
  - no text overlaps another element;
  - nodes wrap and grow in height;
  - connectors stay inside their own step.

**F6. Slide-player delay.**

- Measure first: navigation to first visible slide on `/learn/[itemId]`, split into fetch, the `scene-renderer` chunk and render.
- Fix the largest part.
- Acceptance: the first slide is visible within 1 s of the article data arriving, on a warm local server.
- Record before and after numbers in the tracker.

### Board

**B1. Data** (`db/029_board.sql`)

```sql
CREATE TABLE board_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid REFERENCES content_items(id) ON DELETE SET NULL,   -- null for a free note, or after the item is deleted
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),     -- snapshot of the item title, or the note title
  url text,                                                        -- snapshot of the item URL
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 20000),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  position double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX board_entries_user_item ON board_entries (user_id, item_id) WHERE item_id IS NOT NULL;
CREATE INDEX board_entries_user ON board_entries (user_id, status, position);
CREATE TABLE board_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES board_entries(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX board_comments_entry ON board_comments (entry_id, created_at);
CREATE TABLE item_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  goal_id uuid REFERENCES goals(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('wrong','broken_link','off_topic','thin','other')),
  note text CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz,
  UNIQUE (user_id, item_id)
);
CREATE INDEX item_reports_open ON item_reports (item_id) WHERE resolved_at IS NULL;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
```

The new tables are added to `USER_DATA_TABLES` (`src/lib/storage.ts`) and `src/lib/wipe-copy.ts` (account wipe), child tables before parents.

**What is on the Board:**

- **Saved items.** An item counts as saved when the user's latest `save`/`unsave` for it, *across all goals*, is `save`. Every saved item is on the Board, under the goal of that latest `save`.
- **Saving** an item upserts its entry and keeps any existing status and note.
- **Unsaving** keeps the entry only if it has a note or comments. It then shows as "Not saved" with a Save button.
- **Where this is enforced:** `/api/interactions`, in the same transaction as the `save`/`unsave` insert.
  - On `save` it upserts the entry with a title/url snapshot from `content_items` and the goal.
  - On `unsave` it deletes the entry only when the user's latest state across goals is unsaved and the entry has no note and no comments.
  - Rows saved before this migration are backfilled in `029_board.sql`, for items whose latest state is `save`.
- **Free notes** are entries with no item.
- **Liked items** are not tasks. They appear only under the **Liked** filter, as a plain list with Save buttons.

**B2. API.** Every route uses `authed` and the caller's `user_id`.

- `GET /api/board?filter=all|saved|liked|notes&goalId=` returns:
  - `entries`: `{id, itemId, title, url, summary, source, goalId, goalTitle, saved, status, note, commentCount, updatedAt}`;
  - `liked`: `{itemId, title, url, summary, goalId, saved}`.

  Items with `hidden_at` set are excluded.
- `PUT /api/board/items/[itemId] {goalId, status?, note?, position?}` upserts the entry and returns it.
  - It returns 404 unless the item is linked to one of the caller's goals.
  - Opening a saved card calls it with an empty body, so a row exists before any comment is added.
- `POST /api/board/notes {title, note?, goalId?}` creates a free note.
- `PATCH /api/board/entries/[id] {title?, status?, note?, position?}` edits an entry.
- `DELETE /api/board/entries/[id]` removes the entry and its comments, and unsaves the item in every goal.
- `GET` / `POST /api/board/entries/[id]/comments` lists and adds comments.
- `DELETE /api/board/comments/[id]` deletes one of the caller's own comments.

**B3. UI** (`/board`, nav label "Board", after Learn)

- **Columns:** To explore (`todo`), In progress (`doing`), Done (`done`).
  - A status select on each card works with keyboard and touch.
  - Pointer drag between columns also works and stores `position`.
- **Filters:** All, Saved, Liked, My notes, plus a goal select.
- **Card face:** title, source, goal, a note preview and the comment count.
- **Side sheet** (opens on click):
  - the summary and Open original;
  - "Open in feed" (`/goals/[goalId]/feed?topic=…`);
  - a note textarea that autosaves 800 ms after typing stops and shows a "Saved" status;
  - comments, oldest first, with delete;
  - Remove from Board.
- **New note** creates a free note in To explore.
- **Empty state:** "Cards you save in the feed, or mark Explore later, land here," with a link to Learn.

*Why not embed AFFiNE:*

- AFFiNE's reusable editor, BlockSuite (MPL-2.0), was last published to npm as 0.22.4 in July 2025.
- It installs 316 MB of dependencies, is built on Lit and Yjs, and has not been tested with Next 16 / React 19.
- The Board needs a list, columns, notes and comments, not a block editor or canvas. It follows AFFiNE's doc-plus-board idea with Primer's own components.
- Revisit this if rich documents become a requirement.

### Jobs

- **J1.** `/jobs` with no `?tab` opens **Search**. `?tab=tracker` and `?tab=matches` still work.
- **J2.** "Find openings" on a tracker card runs the in-app job search for that card's role.
  - **Location:** none. Applications and career profiles have no location field; the user can add one in Search setup.
  - **Dedupe:** if a saved search with the same query and location (case-insensitive) exists, it is re-run instead of creating a new one.
  - **Caps:** hitting the 20-search limit or the daily run cap shows the existing plain-language cap message.
  - **Result:** a progress status, then Matches.
  - The external job-board links stay, collapsed, under Matches as "Also search on other sites".
- **J3.** `GET /api/job-searches/[id]/results?postedWithin=1|3|7|30&sort=match|newest`.
  - The response adds `undated: number`: listings without `posted_at` that were dropped because `postedWithin` was set.
  - The UI adds a **Posted** select (Any time, Past 24 hours, Past 3 days, Past week, Past month) and a **Sort** select (Best match, Newest).
  - When `undated > 0` it says "N listings without a date are hidden."

### Mock interview

**M1.** Each dimension, and relevance, is scored 0-5, where 0 means not attempted or nothing relevant.

- `clamp` limits scores to 0-5. The prompt says 0-5 and defines what 0 means.
- `totalOf = round(sum / 25 * 100)`, still on a 0-100 scale.
- The confident threshold moves from 70 to 76 (`CONFIDENT_MIN`) so it keeps its meaning: a dimension sum of 19 or more out of 25, the same answers the old 70 passed. The off-topic gate (relevance ≤ 2) stays.
- Stored totals are not recomputed. History shows them as stored, so new scores read slightly higher for the same rubric. This is accepted and will be noted in the PR.

### Goal form

**G1.** The minutes field keeps the raw text while the user types. On blur and on submit it is parsed, clamped to 5-240 and shown as a plain number.

The same fix goes to every `type=number` input whose `onChange` stores `Number(e.target.value)`, found by a search over `src`.

### Stories

**S1.** A "How stories work" panel that can be collapsed (the collapsed state is kept in `localStorage`). It covers:

- the format: one real situation told as Situation, Task, Action, Result, with a number in the Result;
- why to have 8-12 stories;
- that Mock and the feed match stories to questions;
- three ways to start: draft from your resume, write one yourself, or practise in Mock.

Each story field also gets a one-line hint and an example placeholder.

### Profiles

**P1.**

- **Platform list:**
  - grouped Core / Useful / Optional, using the relevance the platforms API already returns for the career profile;
  - each platform shows its status: Not started, Imported, or its check score.
- **Platform page:** a three-step stepper.
  1. **Bring in your profile**: paste or upload.
  2. **See what recruiters see**: checks and score.
  3. **Improve wording**: rewrites.

  Each step has one explanatory sentence and one primary action.
- Every empty state names the next step, and jargon is replaced with plain words.
- The APIs don't change. The component is split along the three steps.

### Self-hosting

- **H1 (#2).**
  - A new side-effect module `src/lib/env-clean.ts` deletes from `process.env` any `*_BASE_URL` variable that is set but empty.
  - It is the **first import** of `src/lib/llm.ts` and of every entry point that loads `.env` (`src/worker.ts`, the enqueue/`.env` loader). It must run before `@ai-sdk/anthropic` is evaluated, because that package builds a default provider on import.
  - The test imports `src/lib/llm.ts` with `ANTHROPIC_BASE_URL=""`.
  - `.env.example` comments the line out.
  - A test imports `@ai-sdk/anthropic` with `ANTHROPIC_BASE_URL=""` after the startup step and expects no throw. It must fail when the startup step is removed.
- **H2 (#3).** The README's run section and `.env.example` say: after editing `.env`, run `docker compose up -d <service>`; `restart` keeps the old environment.

### Whole-app clarity pass (Q1)

- A browser run as a new user, at 390px and 1280px, through every nav section, including the empty and error states the UI can reach.
- Anything confusing, broken or placeholder-like becomes a Q-item in the tracker.
- Blockers and confusing copy are fixed in this PR. Larger redesigns are listed for the admin.

## Risks

- **Stale like/save state.** A restored deck can show a like or save state that was changed in another tab. Accepted: the cache is per tab and lasts 6 hours, and Refresh fixes it.
- **Too many resources hidden.** The new resource stub rule could hide many curated cards. It is gated by the 40% check in F3b.
- **Mock score continuity.** New mock totals are not comparable with old ones (M1).
- **Name clash.** The Jobs tracker's CSS uses `.board`. The new Board's styles are namespaced `.nb-`.

## Detailed Implementation Plan

Tests set `TEST_DATABASE_URL=postgres://primer:primer@localhost:5433/primer_<track>_test`, where `<track>` is the step's short name.

1. **quick: H1, H2, G1, J1, M1**
   - Modify:
     - `.env.example` and `README.md`;
     - the env loader used by the app and worker (`src/lib/config.ts`, or whichever module loads `.env` first);
     - `src/app/page.tsx` and the other number inputs found;
     - `src/app/jobs/page.tsx`;
     - `src/lib/mock.ts` and `src/components/mock-rubric.tsx`.
   - Tests: unit tests in `test/` for the 0-5 `clamp` and `totalOf` (0 → 0, all 5 → 100), and the H1 import test.
2. **board-db**
   - Create `db/029_board.sql`.
   - Modify:
     - `src/lib/storage.ts` and `src/lib/wipe-copy.ts`;
     - `src/lib/feed.ts`, to exclude `hidden_at`;
     - the item and deepdive routes;
     - quiz selection.
   - Tests: the storage-wipe coverage test, and that the feed excludes hidden items.
3. **feed: F1, F2, F3, F4**
   - Modify:
     - the feed page;
     - `src/lib/feed.ts` (`isStub`);
     - `src/app/api/interactions/route.ts`.
   - Create:
     - `src/app/api/reports/route.ts`;
     - `src/app/api/admin/reports/route.ts`;
     - the Reported cards section in `src/app/settings/page.tsx`.
   - Tests:
     - resource stub rule: 7 words is a stub, 8 is not;
     - a report requires a reason and hides the card for the reporter;
     - admin actions require the owner role;
     - Hide everywhere excludes the card from another user's feed.
4. **board: B2, B3**
   - Create:
     - `src/app/api/board/**`;
     - `src/app/board/page.tsx`;
     - `src/components/board.tsx`.
   - Modify `src/app/layout.tsx` (nav) and `globals.css`.
   - Tests:
     - saved state uses the latest save across goals;
     - unsaving keeps entries that have notes;
     - every route returns 404 for another user's rows;
     - comment and note length limits;
     - DELETE unsaves the item.
5. **jobs: J2, J3**
   - Modify:
     - `src/app/jobs/page.tsx`;
     - `src/components/find-openings.tsx` and `src/components/job-search.tsx`;
     - the results route, and the search creation route (dedupe).
   - Tests: `postedWithin` together with `undated`, `sort=newest`, and dedupe re-running the existing search.
6. **ux: S1, P1**
   - Modify `src/components/story-bank.tsx`.
   - Split `src/components/platform-profiles.tsx` into step components under `src/components/profiles/`.
7. **F5, F6:** reproduce or measure, record the numbers, fix, and record them again.
8. **Ship:**
   1. Run `npm test`, `npm run lint`, `npx tsc --noEmit` and `npm run build`.
   2. Get an oracle code review.
   3. Do the Q1 browser pass.
   4. Fix the findings and re-run the suite.
   5. Update the tracker and open a PR to `main`.
