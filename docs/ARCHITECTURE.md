# Architecture

Next.js 16 app (`src/app`) + one pg-boss worker (`src/worker.ts`) over one Postgres (pgvector). The web app never calls
an LLM; it writes rows and enqueues jobs. The worker does every LLM call (`src/lib/llm.ts`, one call at a time,
interactive lane first).

## Modules (`src/lib`)

| Area | Modules |
|---|---|
| Platform | `config` (zod env, lazy), `db` (pool, `q`), `http` (`authed`/`route`/`readJson`/`apiError`: auth, 415, zod → friendly `{error, code}`), `session`, `auth`, `cache`, `url` |
| Jobs | `jobs` (`defineJob`, `jobView`), `user-jobs` (the list the worker serves and reaps), `research/enqueue` (pg-boss, queue names, research runs) |
| LLM + grounding | `llm` (providers + mock provider), `cli-llm`, `grounding` (`introducedTerms`, `groundText`, `PLACEHOLDER`), `embed`, `rerank` |
| Learning | `research/*` (plan → retrieve → fetch → enrich → quizzes), `connectors/*`, `rag`, `feed`, `deepdive`, `animate`, `scene`, `goals`, `tests`, `aptitude` |
| Careers | `resume`, `resume-import`, `resume-checks`, `skills`, `tailor`, `bullet-coach`, `interview`, `question-gen`, `stories`, `mock`, `brief`, `blueprints`, `profile`, `platform-profiles`, `applications`, `dashboard` |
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

**Grounding.** Anything written about the user is filtered by `grounding.ts`: `introducedTerms(after, reference)` lists
new numbers, capitalised names and job tools; `groundText` drops each sentence that introduces one. Features pass their
own reference (resume, profile, listing, cited sources) and their own placeholder policy.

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

Remaining (largest first):

1. **Mock-LLM markers in production prompts** (`[[TAILOR]]`, `[[MOCK_SCORE followUp=… dims=…]]`, … in ~15 prompts):
   every real model receives test plumbing. Fix: `llmObject(schema, system, prompt, {task, meta})`, the mock dispatches
   on `task`, prompts lose the markers. Touches every prompt + `llm.ts` mock (~250 lines), so it needs its own pass.
2. **`introducedTerms` callers re-implement sentence filtering** (`tailor` bullets, `platform-profiles` headlines,
   `brief` citations, `stories` metrics): each could be `groundText` with an options bag (job keywords, placeholder).
3. **Word tokenisers**: ~8 local `words`/`norm`/`wordSet` regexes (prep, mock, brief, skills, resume, platform-profiles,
   resume-import) with slightly different rules. One `tokens(text, {minLen})` in `grounding.ts` would do.
4. **Specialisation count**: "named at least twice in the job text" counts regex hits, so one mention of "embedded
   firmware" counts twice. Count distinct lines instead (behaviour change, so not done here).
5. **Flaky `feed.test.ts` "≤ 3 of a topic in a row"**: `getFeed` defaults to `Math.random`; the explore step can break
   the run limit. Seed the rng in the test, then check `rankAndArrange`'s final pass.
6. **Exports used only in their own file** (~60, mostly prompts and schemas exported "for tests" that no test imports).
7. Large files: `research/pipeline.ts` (710), `platform-profiles.ts` (~620: parse + checks + rewrite in one file).
