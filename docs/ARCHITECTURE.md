# Architecture

Next.js 16 app (`src/app`) + one pg-boss worker (`src/worker.ts`) over one Postgres (pgvector). The web app never calls
an LLM; it writes rows and enqueues jobs. The worker does every LLM call (`src/lib/llm.ts`, one call at a time,
interactive lane first).

## Modules (`src/lib`)

| Area | Modules |
|---|---|
| Platform | `config` (zod env, lazy), `db` (pool, `q`), `http` (`authed`/`route`/`readJson`/`apiError`: auth, 415, zod → friendly `{error, code}`), `session`, `auth`, `cache`, `url` |
| Jobs | `jobs` (`defineJob`, `jobView`), `user-jobs` (the list the worker serves and reaps), `research/enqueue` (pg-boss, queue names, research runs) |
| LLM + text | `llm` (`llmObject(schema, task, system, prompt)`, `llmText(task, …)`, providers + mock provider), `cli-llm`, `grounding` (`introducedTerms`, `isGrounded`, `groundText`, `PLACEHOLDER`), `text` (`sentences`, `plainWords`, `techWords`, `padded`), `embed`, `rerank` |
| Learning | `research/*` (plan → retrieve → fetch → enrich → quizzes), `connectors/*`, `rag`, `feed`, `deepdive`, `animate`, `scene`, `goals`, `tests`, `aptitude` |
| Careers | `resume`, `resume-import`, `resume-checks`, `skills`, `tailor`, `bullet-coach`, `interview`, `question-gen`, `stories`, `mock`, `brief`, `blueprints`, `profile`, `platforms` (registry), `platform-profiles`, `applications`, `dashboard` |
| Job search | `jobsearch/sources` (APIs), `jobsearch/search` (runs, scoring), `jobsearch/prep` (apply prep) |

## Data flow

```
route (authed + readJson/zod) ──► lib request*() ──► row (queued) + pg-boss send
                                                        │
worker: USER_JOBS ─► job.process(id): claim (queued→running) ─► work(row) ─► finish (ready + columns | failed + failMsg)
                                                        │
route GET (poll) ──► SELECT row ──► jobView(row, "result") = {status, error?, result?}
```

**`defineJob({table, queue, tag, cap, failMsg, claim, work, onFail?, reapSet?})`** is the one async-job primitive, used
by tailor, resume import, job search runs, apply prep, MCQ top-ups, story drafts, mock scoring, company briefs,
platform-profile import and rewrite. It owns: the per-user 24 h cap under an advisory lock (failed enqueues don't count),
reuse of an active row (`active` filter), one never-retried pg-boss job, the atomic claim (a duplicate delivery is a
no-op), the ready/failed finish, and the stale-row reaper (`reapSql`: run for the user on each request, and for everyone
at worker start and daily). Research runs, deep dives, interview questions and animations are shared or goal-keyed and
keep their own flows (`research/enqueue`, `deepdive`, `research/questions-job`, `animate`).

**LLM tasks.** Every call names its task: `llmObject(schema, { task: "enrich", n }, system, prompt)`. Real providers see
only system + prompt; the mock provider (tests) shapes its answer from the typed task (`LlmTask` in `llm.ts`) and rejects
any prompt carrying a `[[MARKER`, so test plumbing can't reach a model. Budget-counted callers share `LlmCall`.

**AI engine settings.** `ai-settings.ts` resolves the engine for every call: the owner's `app_settings` row `ai`
(provider, model, base URL, API key) over `.env`, field by field (a missing model/base URL/key falls back to that
provider's `.env` value). `llmObject`/`llmText` call `currentAi()`, which re-reads the row at most every 10 s (the app
process forgets it on save), and pass the result to `getModel(task, ai)` or the CLI runner. Keys are AES-256-GCM
ciphertext (HKDF of `BETTER_AUTH_SECRET`), decrypted only in the worker/app process, shown as set/not set; a key is
bound to its endpoint (changing provider or base URL drops it; the `.env` key only goes to the `.env` base URL). Each
worker upserts a `worker_heartbeats` row every minute (role, engine in use, `claude`/`codex` version + logged in via
their own status commands — booleans only — and Ollama reachable + models); `GET /api/ai` (owner) turns the last 3
minutes of heartbeats into per-provider ready/reason. "Test connection" is an `ai_tests` row + the interactive
`ai-test` queue: one tiny structured call, latency or a redacted error. Routes: `GET/PUT/DELETE /api/ai` (owner),
`GET /api/ai/current` (any user: provider + model), `POST /api/ai/test`, `GET /api/ai/test/[id]` (owner).

**Grounding.** Anything written about the user is filtered by `grounding.ts`: `introducedTerms(after, reference)` lists
new numbers, capitalised names and job tools; `isGrounded(text, reference, {placeholder?, jobKeywords?})` is the one
predicate every guard uses (tailor bullets/summary, profile rewrites, brief claims, story metrics, interview outlines);
`groundText` applies it per sentence. Features pass their own reference (resume, profile, listing, cited sources).

**Platform registry.** `platforms.ts` is typed data: one entry per job/profile platform (fields with limits, rules,
import formats, regions, role families). `platform-profiles.ts` never branches on a platform id: `platformChecks` runs the
entry's rules through ten generic checks (present, minLen, maxLen, count, keywords, metric, specific, matches, fresh,
consistent; the first failing rule of an item decides it), rewrites take limits and labels from the entry's fields, and
the pasted-text parser reads the entry's field labels. Routes validate ids with `isPlatform` (own keys only); the DB
column only checks the id's shape (026). Adding a platform = one entry + its rule table in docs/PLATFORM-PROFILES.md;
registry property tests cover every entry.

**Feed arrangement.** `rankAndArrange` takes an injected `rng` (`getFeed(goalId, rng)`; tests pass `seededRng`). Explore
picks follow the topic quota whenever a card allows it, and the opener move is skipped if it would lengthen a topic run,
so "at most 3 cards of one topic in a row" holds whenever the topics have enough cards (property-tested over 200 seeds).

## Audit (ranked, Dec 2026)

Done in this pass:

1. **Async job pattern ×10** (claim/finish/fail/reap/dedupe copied per feature; 3 tables cast `as "tailor_jobs"`;
   brief/story/mock rows missing from the reaper, and dedupe windows of 40/15 min instead) → `defineJob` + `USER_JOBS`.
2. **Reaper gaps (bug)**: `company_briefs`, `story_drafts`, `mock_scorings` were never reaped; apply prep, profile
   rewrite and job-search dedupe kept returning a dead row until a worker restart or the 04:00 sweep. Now every job table is
   reaped, and per user on each request.
3. **Grounding helpers spread across `resume.ts` and `jobsearch/prep.ts`** (mock, brief, stories, profiles imported
   apply prep for its guard) → `grounding.ts`.
4. **Daily caps read from `process.env` directly** (`MOCK_`, `BRIEF_`, `STORY_DRAFT_DAILY_CAP`) → `config`.
5. **QA-shaped vocabulary**: the role-family list matched product names from one QA example (LedgerSMB, GnuCash, Odoo)
   → category words; the list is documented as domain data, and its test checks the rule for every family.
6. **Dead code**: arXiv RSS fetch/parser (+ fixture, test); `export` dropped from job failure messages.
7. **Poll responses** built by hand in 6 places → `jobView`.

Done in the second pass:

8. **Mock-LLM markers in prompts** (`[[TAILOR]]`, `[[MOCK_SCORE followUp=… dims=…]]`, … at 19 prompt sites) → typed
   `LlmTask` beside the prompt; markers removed; the mock rejects marker prompts. Manim requests stored with the old
   marker line are stripped before use.
9. **Feed "≤ 3 of a topic in a row" (bug)**: explore picks ignored the topic quota and the opener move could extend the
   first topic's run (seen as a flaky test) → both fixed, property test added, integration test seeded.
10. **Repeated guard/normalisers** → `isGrounded` (8 call sites), `text.ts` (sentence split ×9, `plainWords` ×2,
    `techWords`/`padded` ×4), with property tests.
11. **Role-family mentions (behaviour fix)**: "named twice in the job text" counted regex hits, so "embedded firmware for
    microcontrollers" counted as 3; it now counts sentences/lines that mention the family.

Remaining (largest first):

1. **Exports used only in their own file** (~60, mostly prompts and schemas exported "for tests" that no test imports).
2. Large files: `research/pipeline.ts` (~710), `platform-profiles.ts` (~620: parse + checks + rewrite in one file; the per-platform data moved to `platforms.ts`).
3. Tokenisers with deliberately different rules stay local and named for their rule: `prep` metric words, `brief`
   citation-aware sentences and content words, `feed` ASCII title words, `skills` aliases, `resume-import` URL keys.
