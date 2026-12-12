# Job filters, in-app help, and one-glance clarity

Status: rev 3. EGM goldfish review: comprehension, critic and implementation readiness, plus one re-audit. Tracker: [job-filters-clarity-tracker.md](job-filters-clarity-tracker.md).

Primer is a self-hosted job-search companion: Next.js 16, Postgres, and a background worker.

- A **job search** (a role, an optional location, and the sources to search) pulls listings into `job_listings`.
- Each listing is scored against the user's resume into `job_matches`, with a 0-100 fit score.
- **Matches** (`src/components/job-search.tsx`, the `Matches` component) lists up to 300 matches for one search through `GET /api/job-searches/[id]/results`.

## Problem

The admin asked for three things:

1. **Filters.** Users want to narrow matches to the jobs they would take: salary range and similar filters. These must look good and be easy to use.
2. **Help.** Users want ⓘ info buttons and "how to use" instructions, so they never have to guess what a control or section does.
3. **Clarity.** Every page and section should be understandable at a glance, with no overlapping elements anywhere.

## Current behaviour (verified in code and data)

**Matches filters today** are status (New / Saved / Dismissed / Applied), minimum fit, posted within 1/3/7/30 days, and sort (best match / newest). Minimum fit is applied in the client; the rest are server query parameters.

**`job_listings` columns:** `title`, `company`, `location` (text), `remote` (boolean or null), `salary` (free text or null), `description` (text), `posted_at`, `source`.

**Data on the dev DB** (630 listings):

| Field | How often it is set | Notes |
|---|---|---|
| `salary` | 41 (6.5%) | The `hn` source sets it most often (19 of 44). Greenhouse never does (0 of 404). |
| `remote` | 229 (36%) | |
| `location` | 628 | |
| `posted_at` | 630 | |

Salary text is free-form and comes in many shapes:

- `$170k to $200k base + profit share`
- `₹45-65 LPA`
- `£45k–£175k`
- `US: $20/hr + equity; India: USD 1,500/month`
- `$3.5k–$5k/month`
- `USD 50,000–USD 80,000`
- `Visa + €10k Signing Bonus` (not a salary)
- `INR 1 per-year-salary` (junk)

Many US Greenhouse postings put a pay-transparency range only in the description.

There are no help or info affordances beyond the page ledes and the Stories "How stories work" panel.

## Goals

1. **Filters.** Matches can be narrowed by:
   - **Salary**
   - **Work mode** (remote / hybrid / on-site)
   - **Experience asked**
   - **Seniority**
   - **Posted**
   - **Minimum fit**
   - **Status**
   - a text search over title, company and location.

   Each option shows how many matches it would leave.
2. **Honest about missing data.** No filter quietly drops a listing that doesn't state a value. The UI always says how many jobs a filter hid because they don't state it, and lets the user include them.
3. **Clean layout.** The filter bar looks calm and polished on phone and desktop, with nothing overlapping. Active filters show as pills, each with an ×, plus Clear all. Filters survive reload and sharing because they live in the URL.
4. **Help.**
   - An ⓘ button explains each non-obvious control in one or two sentences.
   - Every page has a "How to use this page" guide.
   - The guide opens on its own only on the Learn home and Jobs pages. On other pages it stays one click away.
   - A phone screen shows at most about 3 ⓘ buttons.
5. **Layout check.** An automated audit finds no covered or clipped text and no sideways scrolling on any listed page or state, at 390, 768, 900 and 1280 px.
6. **First-glance check.** A first-glance review finds every page understandable.

Non-goals:

- currency conversion;
- extracting fields with an LLM;
- new job sources;
- changing how the fit score works;
- a job-type or source filter. Job type is unknown for about 89% of listings, and source is a debugging detail. Job type still shows as a pill on cards when known.

## Design

### 1. Listing facets (`src/lib/jobsearch/facets.ts`)

`facetsOf(listing)` is a pure function. It runs when matches are read and is never stored, so improving the parser improves old rows too, and no migration is needed.

Results are cached in a module-level `Map` keyed by `listing id + fetched_at`, capped at 5,000 entries; the oldest entries are evicted first. This keeps the 3-second poll cheap.

```ts
type Facets = {
  salary: { min: number; max: number; currency: string } | null; // annual, in that currency
  workMode: "remote" | "hybrid" | "onsite" | null;
  seniority: "entry" | "mid" | "senior" | "lead" | null;
  yearsAsked: number | null;        // yearsRequired() from search.ts: the largest "N+ years experience" stated
  jobType: "full_time" | "part_time" | "contract" | "internship" | null;  // card pill only
};
```

**Salary.**

- **Input.**
  - HTML entities are decoded first: `&mdash;`, `&ndash;`, `&nbsp;`, `&#36;` and the like.
  - The `salary` field is tried first. If it yields nothing valid, the description is tried, but only text within 160 characters after a pay word: salary, compensation, pay range, base pay, CTC, LPA, per annum, OTE.
- **Range shapes.** A range is `A (–|-|—|to) B`; a single value `A` counts as min = max. "Up to B" means min = max = B, and "A+" means min = max = A.
- **Units.**
  - Currency comes from a symbol or a code. `$` next to CAD/AUD/SGD means that currency; a bare `$` means USD.
  - `k` multiplies by 1,000; `LPA` or `lakh` by 100,000; `crore` by 10,000,000.
  - Hourly amounts (`/hr`, `per hour`, `hourly`) are multiplied by 2,080, monthly by 12 and weekly by 52.
- **Several ranges.** If the text has more than one range (for example by region), the one in the user's chosen currency wins; otherwise the first.
- **Believable band per year.**
  - USD, EUR, GBP, CAD, AUD and SGD: 10,000 to 2,000,000.
  - INR: 100,000 to 100,000,000.
- **What becomes null.** Anything outside its band, bonus- or equity-only phrases, and ranges where max < min or max > 5 × min all become null, which the UI shows as "not listed". A unit-less `USD 2,400` falls under the band and is not listed.

**Work mode.**

- **Hybrid:** "hybrid" in the title or location, or in the description only as a work phrase: `hybrid (role|position|work|working|schedule|model|setup)`, `(work|working) hybrid`, or `\d days? (in|from) (the )?office`.
- **Remote:** `remote === true`, or a whole-word "remote" in the title or location.
- **On-site:** `remote === false`, or "on-site", "onsite" or "in office" in the title.
- **Otherwise:** null.

**Seniority.** Derived from the title using the scorer's own regexes in `search.ts`, so a card's label never contradicts the fit reasons. "lead" is a finer split of the titles the scorer already treats as senior. The regexes are exported from there, not duplicated.

| Value | Title words |
|---|---|
| entry | junior, jr, intern, internship, graduate, entry level, trainee, fresher, or associate not followed by director/manager |
| lead | lead, head of, director, vp, or "engineering manager" |
| senior | senior, sr, staff, principal, architect |
| mid | a level number such as "II" or "2" with no other match |

If the title matches nothing, the description decides by `yearsAsked`: under 2 is entry, 2–4 is mid, 5 or more is senior. If that is null too, seniority is null. Every keyword uses word boundaries (`\b`), so "International" and "Leading" never match.

**Job type** comes from the title, plus the first 600 characters of the description, using word-boundary keywords.

### 2. API: `GET /api/job-searches/[id]/results`

**Fetch everything first.** If a search has more than 3,000 matches, the 3,000 with the highest fit score are used. The SQL limit no longer comes before the filters. SQL keeps the `status` and `postedWithin` checks and fetches every match for the search, capped at 3,000 rows.

That would be heavy if it sent full descriptions, so:

- **Short read for every row:** `left(description, 600)` plus `l.fetched_at`, which is added to `MATCH_SELECT` and `MatchRow` as the cache key.
- **Full text only on a cache miss:** a second query, `SELECT id, description FROM job_listings WHERE id = ANY($1)`, fetches full descriptions only for rows not in the facet cache. Descriptions are already cut to 8,000 characters when imported. So a poll reads 600-character previews once the cache is warm.
- The response sends only the first 600 characters of each description.
- Nothing in the client reads more than this preview from this route.

**Pipeline.**

1. Compute facets for every row.
2. Apply the JS filters.
3. Sort: best match, or newest.
4. Return the first 300 rows.

**Query parameters** (zod-validated; invalid values are ignored):

| Parameter | Values |
|---|---|
| `q` | text, up to 100 characters |
| `salaryMin`, `salaryMax` | integers, annual |
| `currency` | ISO code |
| `workMode` | comma-separated list |
| `seniority` | comma-separated list |
| `yearsMax` | 0–20. The UI offers "Up to 2 years", "Up to 5 years" and "Any"; the facet buckets match: `0-2`, `3-5`, `6+`. |
| `minFit` | 0–100 |
| `unknown` | comma-separated list of facet names (`salary`, `workMode`, `seniority`, `years`): for each one, also keep jobs that don't state it |

**Filter rules.**

- **Salary** keeps a listing whose range overlaps [salaryMin, salaryMax] in the chosen currency. Listings that state pay in another currency are excluded and counted under `hidden.otherCurrency`.
- **Each facet filter** keeps the matching listings. Listings with no value for that facet are excluded and counted under `hidden.<facet>`, unless the facet is in `unknown`.
- **Hidden counts** are worked out against the other active filters, so a job with no salary that a keyword search already dropped isn't counted. Because of that, a job can count toward more than one hidden facet.

**Response.**

```json
{
  "matches": [...],
  "running": false,
  "undated": 0,
  "total": 120,
  "shown": 23,
  "hidden": {"salary": 80, "otherCurrency": 4, "workMode": 0, "seniority": 0, "years": 0},
  "facets": {
    "workMode": {"remote": 17, "hybrid": 3, "onsite": 9, "unknown": 91},
    "seniority": {...},
    "years": {"0-2": 5, "3-5": 12, "6+": 4, "unknown": 99},
    "currency": {"USD": 30, "INR": 6},
    "salaryRange": {"USD": [57000, 400000]}
  },
  "currency": "USD"
}
```

- `total` counts matches for the status and posted filters before the JS filters.
- `shown` counts matches after all filters, before the 300 limit.
- Facet counts use every active filter except their own (standard faceting).
- Each match carries `facets`. `readMatch` and `JobMatch` in `src/lib/types.ts` gain the new field.

**Currency.** The default is the most common salary currency in the results. If no result has a salary, the career profile region decides through `getProfile()` (`src/lib/profile.ts`): India means INR, anything else USD. The response returns `currency`; the client writes it to the URL only after the user changes it.

### 3. Filter UI (`src/components/job-filters.tsx`, rendered by `Matches`)

**Layout at 900 px and wider.**

- The bar holds one row: search field, then Salary, Work mode, Experience, Seniority, Posted, Fit, then Sort on the right.
- Status (New / Saved / Dismissed / Applied) stays as the segmented control above the bar.
- If the chips don't fit, the row scrolls sideways inside its own container with edge fade masks; it never wraps over the results.
- The bar is not sticky. That avoids content hiding under it, and the audit's false positives.

**Chips.**

- Each chip is a button that opens a single panel (`popover="auto"`) placed under the chip: `position: fixed` from the chip's `getBoundingClientRect()` on open, clamped to the viewport.
- Nothing is nested inside a popover: panels contain no ⓘ or other popovers. Their help is a one-line muted note.
- An active chip shows its value ("Salary · $120k+") in the accent style.
- Options show counts and are disabled at 0.
- Each panel has a checkbox "Include jobs that don't say (91)", off by default.
- **Salary panel:**
  - currency select (only currencies present, each with a count);
  - Min and Max number inputs (annual);
  - up to 4 rounded presets from the observed range (e.g. 50k+ … 200k+; 10 LPA+ … for INR);
  - "Include jobs with no salary listed (80)";
  - the note "Only 41 of 120 jobs state a salary. 4 more state it in another currency."
  - No dual-thumb slider.

**Below the bar.** One line, "Showing 23 of 120 jobs", plus a plain sentence when anything is hidden for missing data ("80 hidden because they don't list a salary · Include them"). Then the active-filter pills (each with ×) and Clear all. The pills row scrolls sideways instead of wrapping.

**Phone (under 900 px).**

- The search field plus a **Filters (n)** button opening a bottom-sheet `<dialog>` (modal, so focus is trapped).
- The sheet stacks the same sections, with a sticky footer: **Show 23 jobs**, then **Clear all**.
- The sheet's controls set state locally and refetch counts; **Show** closes the sheet.

**State in the URL.**

- **What is stored:** the filters live in the query (`tab=matches&search=<id>&q=&salaryMin=…`). `src/app/jobs/page.tsx` adds `search` to the URL state. `go()` and `openDetail()` keep the matches parameters when on Matches and drop them when leaving.
- **How it's written:** with `history.replaceState`, so reload and sharing keep the filters. Back is not promised.
- **How it's read:** from `location.search` in an effect, as the page already does. No `useSearchParams`, which would need a Suspense boundary in Next 16.

**Network.**

- Text and number inputs are debounced by 300 ms. Each request carries a sequence number, and only the newest response is applied.
- The 3-second poll during a running search uses the current filters.

**Match cards** get small pills by the fit ring: salary ("$170k–200k / yr"), work mode, seniority and job type, each shown only when known.

### 4. Help: ⓘ buttons and page guides

- **`src/lib/help.ts`.** A typed `HELP` object: `{ [page]: { guide: { title, steps: string[] }, tips: { [id]: string } } }`.
  - `InfoTip` takes `tip: TipId`, a union type built from `HELP`, so a missing tip fails `tsc`.
  - A unit test checks that each tip is at most 240 characters and each guide has 3 to 5 steps.
- **`<InfoTip tip="jobs.fit" label="Fit score" />`** (`src/components/info-tip.tsx`).
  - A round 22 px "i" button with `aria-label="About fit score"`.
  - It opens `popover="auto"`, positioned with the same fixed-from-rect helper as the filter panels (shared in `src/components/popover-pos.ts`), and has a Close button.
  - It is never placed inside another popover or dialog.
- **`<PageGuide page="jobs" />`** (`src/components/page-guide.tsx`).
  - A "How to use this page" disclosure under the title: collapsed by default, with numbered steps.
  - It opens on its own only on the first visit to `/` (Learn) and `/jobs`. That is tracked in `localStorage` under `primer.guide.<page>`.
  - **Stories:** the existing panel moves into `HELP.stories`. It honours the old `primer.stories.intro-closed` key.
  - **Feed:** the full-height card layout has no room under a title, so the header gets a "?" button that opens the same steps in a `<dialog>`.
- **Pages and their files.**

  | Page | Files |
  |---|---|
  | Learn home | `src/app/page.tsx` |
  | Goal | `src/app/goals/[id]/page.tsx` |
  | Feed | `src/app/goals/[id]/feed/page.tsx` |
  | Questions | `src/app/goals/[id]/questions/page.tsx` |
  | Test | `src/app/goals/[id]/test/page.tsx` |
  | Article | `src/app/learn/[itemId]/page.tsx` |
  | Board | `src/components/board.tsx` |
  | Resume | `src/app/resume/page.tsx`, `src/components/resume-tailor.tsx`, `src/components/resume-checks.tsx` |
  | Profiles | `src/components/platform-profiles.tsx` |
  | Jobs | `src/app/jobs/page.tsx` |
  | Trends | `src/components/trends.tsx` |
  | Stories | `src/components/story-bank.tsx` |
  | Mock | `src/components/mock-interview.tsx` |
  | Settings | `src/app/settings/page.tsx` |

  Login and signup only get their copy checked; they have no guide.
- **Where the ⓘ buttons go** (at most about 3 visible at once on a phone):
  - **Jobs:** fit score; sources; company boards; daily search.
  - **Resume:** tailoring score; gaps.
  - **Profiles:** score.
  - **Mock:** score scale.
  - **Feed:** Got it / Not yet.
  - **Board:** columns.
  - **Settings:** AI engine; cleanup.

### 5. Layout audit and first-glance review

`e2e/layout-audit.mjs` is run with `npm run audit:layout`. It needs `BASE`, `EMAIL` and `PASSWORD`, signs in like `e2e/record-howto.mjs`, and finds dynamic ids through the API: the first goal, the first item, and the first search with matches.

**Pages and states, each at 390×844, 768×1024, 900×800 and 1280×800:**

- every page in the §4 table;
- the jobs tabs: Search, Matches with the filter panel open, the Salary panel open, the phone filter sheet open, and Tracker;
- signed out: login and signup.

**Checks:**

- **Horizontal overflow:** `scrollWidth > innerWidth` on the document.
- **Covered text:** for every visible element with its own non-empty text, in viewport-sized steps while scrolling, `elementFromPoint` at the text's centre must return that element, a descendant, or an ancestor.
  - This covers elements of any kind overlapping each other and replaces a pairwise box check.
  - `.sr-only` and `clip`-ed elements are skipped.
  - Elements under an open popover or dialog are skipped while it is open; the popover's own content is checked.
- **Clipped text:** checked horizontally and vertically (`scrollHeight > clientHeight + 1` too) on elements with `overflow: hidden`. Skipped when `text-overflow: ellipsis` or `-webkit-line-clamp` is set on purpose.
- **Covered controls:** interactive elements must have a non-zero size and pass the same `elementFromPoint` test.

The script writes `/tmp/primer-audit/report.json` plus screenshots, and exits non-zero on any failure. Fixes are limited to CSS and markup in the files of the page that failed.

**First-glance review.** A fresh-context reviewer looks at one 1280 and one 390 screenshot per page and states in one sentence what the page is for and what to do first. Pages where that sentence is wrong get fixed. Each page needs:

- a title;
- a one-line lede;
- one obvious primary action;
- next-step empty states;
- no unexplained jargon.

## Alternatives considered

- **Store facets in columns.** Rejected for now: it needs a migration and a backfill, and the stored values go stale whenever the parser improves. With caching, computing them on read costs very little. Revisit if users want to filter across all their searches.
- **Use an LLM for extraction.** Rejected: it costs money and is slow. The regex and band rules cover the formats in the data, and anything they can't parse is counted openly.
- **Use a tooltip or popover library.** Rejected: native `popover`, `<dialog>` and one small positioning helper are enough.

## Risks

- **Salary coverage stays low.**
  - Only about 6.5% of listings have a salary field. The description fallback helps mainly with US Greenhouse listings.
  - India listings rarely state INR pay (8 of 275), so the panel says how many jobs state pay.
  - Coverage before and after is measured and recorded.
- **Parser mistakes.** Covered by unit tests built from every real sample in "Current behaviour", plus the Greenhouse em-dash and multi-region cases, and the band rules.
- **3,000-row fetch.** Measure the route's time on the largest dev search. The goal is under 300 ms warm.
- **Audit misses.** The audit can't check worst-case long text or late-loading fonts. Fonts are local; QA uses real long titles from the data.

## Detailed Implementation Plan

1. **facets**
   - Create `src/lib/jobsearch/facets.ts`. In `src/lib/jobsearch/search.ts`, export `yearsRequired` and the title regexes; don't move them.
   - Tests in `test/unit/job-facets.test.ts` cover:
     - every salary sample;
     - Greenhouse `&mdash;` text and multi-region text;
     - bands;
     - work mode, including "hybrid retrieval" not counting as hybrid;
     - seniority word boundaries, including Product Manager not counting as lead;
     - job type.
   - Measure salary coverage on the dev DB: from `salary` only, then with the description too.
2. **api**
   - Modify `src/app/api/job-searches/[id]/results/route.ts`, `src/lib/jobsearch/api.ts` (`MATCH_SELECT` description window, `toMatch` facets) and `src/lib/types.ts` (`JobMatch.facets`).
   - In `test/integration/jobsearch-filters.test.ts`, add fixtures with salary, description, remote and title variety. Fixtures: 6 listings with known facets, each test asserting exact counts. The 300-limit test inserts 320 matches in one SQL `generate_series` insert. Assert every parameter, the `hidden` counts, facet counts excluding their own facet, `total`/`shown`, and that the 300 limit is applied after filtering.
   - Measure route latency.
3. **ui**
   - Create `src/components/job-filters.tsx` and `src/components/popover-pos.ts`.
   - Modify:
     - `src/components/job-search.tsx`: `Matches` uses the filters; `readMatch` keeps facets; the client-side min-fit filter is removed.
     - `src/app/jobs/page.tsx`: URL state.
     - `src/app/globals.css`: a `/* jobs: filters */` region.
4. **help**
   - Create `src/lib/help.ts`, `src/components/info-tip.tsx`, `src/components/page-guide.tsx` and `test/unit/help.test.ts`.
   - Modify every file in the §4 table.
5. **audit**
   - Create `e2e/layout-audit.mjs` and add the `audit:layout` script to `package.json`.
   - Run it and fix the failures within the failing pages' files.
   - Do the first-glance review and fix its findings.
6. **ship**
   - Run `tsc`, the full suite and `next build`.
   - Get an oracle review and run browser QA.
   - Open the PR.
   - Run a goldfish PR review and fix until it is clean, then merge (the admin authorized merging after a clean goldfish review).
