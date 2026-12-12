# Primer

A self-hosted job-search companion. Primer finds openings that fit your resume, tracks every application, tailors your resume and profiles to each job, and prepares you for the interview. For any skill a job asks for that you don't have yet, it gives you a short feed of lessons and quizzes. It never applies for you: it prepares, and you submit on the employer's site. Open source; it runs on a local model, your own API key, or your Claude/ChatGPT subscription.

## How to use

[![A moving preview of Primer's walkthrough: click to watch the full video](docs/media/walkthrough.gif)](https://madhurparwal78.github.io/primer/media/walkthrough.mp4)

**[Watch the walkthrough](https://madhurparwal78.github.io/primer/media/walkthrough.mp4)** (3:26): 0:03 Start here · 0:16 Find jobs · 0:44 Track and apply · 0:55 Tailor your resume · 1:13 Profiles · 1:34 Trends · 1:42 Stories · 1:53 Interview prep · 2:27 Learn · 2:55 Board · 3:10 Settings

**Start here:** upload your resume on **Resume** and set your target role in **Settings**. Everything below works from them. Every page has a **How to use this page** guide, and the ⓘ buttons explain each control.

1. **Find jobs that fit.** Jobs opens on Search. Enter a role (and optionally a location) and press Run now. Each match gets a fit score, the reasons for it and the skills you're missing. Narrow the list by text, salary range, work mode, years of experience asked, seniority, date posted and minimum fit; listings that don't state a filtered detail are hidden and counted, with a link to include them. Sort by newest and save the ones you want.
2. **Track and apply.** Saved jobs land in the Tracker. Open a job's details and timeline, then press Prepare application to get a cover letter, answers to likely screening questions and a tailored resume copy, written from your resume and the listing only. Find openings runs a new in-app search for that job's role.
3. **Tailor your resume.** Pick a job and Primer rewrites your summary and bullets around its keywords, but only where your resume already backs them up. You see the fit score before and after, skills to add, and gaps to learn. Accept the changes you want and it saves a copy; your master resume is never changed.
4. **Fix your profiles.** Profiles covers LinkedIn, Naukri, Indeed, GitHub and 15 more, grouped by how much they matter for your role. For each one there are three steps: bring in your profile, see what recruiters see (score and fixes), and get better wording.
5. **Know the market.** Trends shows the skills employers hiring for your role ask for most, and how your resume compares with the top 12.
6. **Bank your stories.** Stories holds short, true answers to "tell me about a time…" questions. Write one yourself, tagged with the skills it shows, or draft a few from your resume, then practise them in Mock.
7. **Prepare for the interview.** Make an interview goal from a job. The feed opens each topic with a likely question ("Answer first"), then the cards that explain it. Mock interview scores a written answer from 0 to 5 on five skills, says what worked and what to improve, and asks a follow-up when the answer leaves a gap.
8. **Learn the missing skills.** For any skill a job asks for, Primer researches real sources once and turns them into a swipeable feed: key points, Got it, quick checks, and previous/next buttons. Deeper opens a sourced article with a slideshow, and going back returns you to the same card.
9. **Keep it on your Board.** Cards you save, or mark Explore later, land on the Board. Move them from To explore to In progress to Done, and add a note or comments.
10. **Make it yours.** Settings holds your target role, level and region, the AI engine (owner only) and four themes, including dark and high contrast.

## How it works

- **Finding and tracking jobs** uses no LLM. Searches pull from public job APIs and company boards. The fit score blends skill coverage with embedding similarity computed on your machine (MiniLM), and goes down when a listing asks for much more experience than you have.
- **A model is used for writing and reading.** That covers resume tailoring, cover letters and screening answers, profile imports and rewrites, interview questions and briefs, story drafts, mock scoring, and lesson research and articles. Only the worker calls it; the web app only queues jobs.
- **Grounding:** text written about you (tailored bullets, cover letters, answers, stories, profile rewrites, mock "better answers") may only use facts from your resume and the job. A sentence that adds a number or a name you never gave is dropped, and gaps read `[add detail]`. Tailoring and profile rewrites also drop skills your resume doesn't show.
- **Your data** (resume, profiles, applications, stories, notes) is private to your account on your server. With a hosted model or a subscription CLI, the text it works on is sent to that provider; with Ollama it never leaves your machine.

## Run it

Requirements: Docker, plus either [Ollama](https://ollama.com) or an API key.

```bash
cp .env.example .env            # choose LLM_PROVIDER
ollama pull qwen3:4b            # if LLM_PROVIDER=ollama
docker compose --profile app up --build                    # db + app + worker on http://localhost:3000
```

After editing `.env`, run `docker compose up -d <service>` (e.g. `app worker`); `docker compose restart` keeps the old environment.

Optional sources: set `CRAWL4AI_API_TOKEN` (any random string), `SEARXNG_URL_DOCKER=http://searxng:8080` and `CRAWL4AI_URL_DOCKER=http://crawl4ai:11235` in `.env`, then add `--profile search`.

Local development (Node 24+):

```bash
npm install
docker compose up -d db
npm run migrate
npm run worker                  # terminal 1
npm run dev                     # terminal 2
```

### LLM providers

`LLM_PROVIDER` = `ollama` (default, free, local) | `anthropic` | `google` | `openai-compatible` | `claude-cli` | `codex-cli` | `mock` (tests). Only the worker calls the model (research, writing, scoring). The web app never calls it directly; it only queues jobs.

**Choose the engine in the app:** the owner can pick the provider, model, base URL and API key in **Settings > AI engine** (presets for xAI, Groq and OpenRouter), see which engines are ready on the running workers (CLIs installed and logged in, Ollama reachable and its models) and run **Test connection**. `.env` stays the default: a setting saved in the app wins, fields left empty fall back to `.env`, and **Reset to .env** removes it. Workers pick up a change within about 10 seconds. API keys are encrypted at rest (AES-256-GCM, key derived from `BETTER_AUTH_SECRET`; changing that secret means re-entering the keys), never sent back to the browser (it only shows "set" / "not set") and never logged. A saved key is only sent to the base URL it was entered with; changing provider or base URL drops it.

- **openai-compatible:** any OpenAI-style Chat Completions endpoint via `OPENAI_COMPATIBLE_BASE_URL` + `OPENAI_COMPATIBLE_API_KEY`: Groq, OpenRouter, a local llama.cpp `llama-server`, or **xAI (Grok)** with `OPENAI_COMPATIBLE_BASE_URL=https://api.x.ai/v1`, your xAI API key and e.g. `LLM_MODEL=grok-4.7` ([xAI docs](https://docs.x.ai/docs/tutorial); xAI marks Chat Completions as legacy but supported).
- **Subscription CLIs (`claude-cli`, `codex-cli`):** uses *your own* subscription through the official, already-installed and logged-in CLI (Claude Code `claude`, OpenAI `codex`). The worker runs it non-interactively (no shell, prompt on stdin, tools disabled / read-only sandbox, timeout `CLI_TIMEOUT_SEC`), asks for JSON that matches the same schemas as every other provider, and validates it (one retry with the validation error). Primer never reads credential files or keychains; the CLI handles its own login. Optional `CLI_MODEL` is passed as `--model` / `-m` (e.g. `haiku`).
  - This works only when the **worker runs on the host** (`npm run worker`), where the CLI and its login live — not inside Docker.
  - Usage counts against that plan's limits and is subject to its terms; intended for personal, self-hosted use.
  - Tested with Claude Code 2.1.x and codex-cli 0.164. A `gemini-cli` provider is documented-but-untested and therefore not implemented (the Gemini CLI was not available to verify its flags).

### Connect Claude Code or Codex (use your subscription)

Research quality and speed improve a lot with a bigger model. If you already pay for Claude (Pro/Max) or ChatGPT (Plus/Pro), Primer can use it through the **official** command-line tools, signed in as you. No API key needed.

**1. Install and sign in once** (on the machine that runs Primer):

| | Claude Code | Codex |
|---|---|---|
| Install | `npm install -g @anthropic-ai/claude-code` | `npm install -g @openai/codex` |
| Sign in | run `claude` once and follow the login | `codex login` (choose "Sign in with ChatGPT") |
| Check | `claude --version` | `codex login status` shows "Logged in using ChatGPT" |

**2. Point Primer at it:** as the owner, choose Claude Code or Codex in **Settings > AI engine** (it shows whether the worker found the CLI and its login), or set it in `.env`:

```bash
LLM_PROVIDER=claude-cli     # or: codex-cli
CLI_MODEL=                  # optional: e.g. haiku / sonnet (Claude) or a Codex model name; empty = the CLI default
CLI_TIMEOUT_SEC=300
SEARXNG_URL=http://localhost:8888      # host addresses for the optional search/crawl sidecars
CRAWL4AI_URL=http://localhost:11235
```

**3. Run the worker on your machine, not in Docker** (the CLI and its login live on your machine; Primer never copies your login into a container):

```bash
docker compose stop worker      # the app, db and sidecars keep running in Docker
npm install                     # first time only
npm run worker                  # leave this running (or: nohup npm run worker > worker.log 2>&1 &); videos: see "Good to know"
```

**4. Check it:** tailor your resume to a job, or press Research on any goal. The goal page shows the stages moving; the worker log shows each step.

To switch back to the local model: choose Ollama in Settings > AI engine (or set `LLM_PROVIDER=ollama`), stop the host worker (Ctrl+C) and run `docker compose --profile app up -d worker`.

What we measured on an M1 Pro (one structured planning call, and one full research run):

| Provider | Planning call | Full research run ("How compound interest works") |
|---|---|---|
| `codex-cli` (ChatGPT login) | 6.5 s | 8 min, 23/23 cards fully summarized, 0 fallbacks |
| `claude-cli` default model | 6.0 s | not run |
| `claude-cli` with `CLI_MODEL=haiku` | 9.3 s | not run |
| Ollama `qwen3:4b` (local) | not measured | 15-27 min, about 40% of cards fell back to extracts |

Good to know:
- Calls count against your plan's usage limits and follow its terms. This is meant for **personal, self-hosted** use, not for selling access to your subscription.
- **Videos:** the host worker can't reach the optional Manim renderer (it sits on a private Docker network, on purpose). Split the work: the host worker does everything that needs the LLM (it writes the Manim code), a render-only worker in Docker sends that code to the renderer:

  ```bash
  nohup env WORKER_ROLE=llm npm run worker > worker.log 2>&1 &                       # host: research, articles, Manim code
  WORKER_ROLE_DOCKER=render docker compose --profile app --profile animate up -d worker   # Docker: renders only, no LLM
  ```

- **Keep the host worker running (macOS):** a worker started from a terminal stops when that terminal closes. Install it as a login service instead; it starts at login, runs with `WORKER_ROLE=llm`, and restarts itself if it stops:

  ```bash
  ./scripts/install-host-worker.sh     # logs: .worker.log   remove: launchctl bootout gui/$(id -u)/com.primer.worker
  ```

  `WORKER_ROLE` is `all` (default: one worker does everything), `llm` (everything except rendering) or `render` (only renders). Render errors go back to the LLM worker for a fix (at most 2, stops when the same error repeats). Your CLI login never enters a container, and the renderer stays off the network.
- Keep the machine awake while research runs.

### Choosing a model

One fixed enrichment batch (8 Wikipedia items: engines, photosynthesis, vaccines, sourdough), 2 runs each, on an M1 Pro (16 GB). "Passing gates" = grounded summary and at least 2 grounded key points; flows = grounded 3-6 step flows.

| Setup | Valid JSON calls | Items returned | Items passing gates | Grounded flows | Median time / batch |
|---|---|---|---|---|---|
| Ollama `qwen3:4b` (default) | 2/2 | 88% | 88% | 14/16 | 119 s |
| Ollama `qwen3:1.7b` | 2/2 | 88% | 88% | 14/16 | **35 s** |
| Ollama `gemma3:4b` | 1/2 | 44% | 44% | 7/16 | 93 s |
| mlx-lm server, `Qwen3-4B-4bit` (openai-compatible, thinking off) | 0/2 | 0% | 0% | 0/16 | 87 s |

- **Default stays `qwen3:4b`**: nothing beat it on validity in this test; it is the safer choice for summaries and quizzes.
- **Faster laptops-first option:** `LLM_MODEL=qwen3:1.7b` (`ollama pull qwen3:1.7b`) tied on every structural check and was ~3.4x faster. Read a few cards before committing to it: these checks can't judge nuance.
- **gemma3:4b** produced unparseable JSON on one of two calls.
- **mlx-lm's server** doesn't enforce JSON schemas (no constrained decoding), so its output never matched the schema; Ollama constrains output to the schema, which is why its JSON is reliable. llama.cpp was not installed and was not tested.

## Job search (finds and prepares; you apply)

Modeled on [job-ops](https://github.com/DaKheera47/job-ops): Primer searches job sources, scores each listing against your saved resume and prepares an application. **It never submits anything.** You open the listing and apply on the employer's site, then press "mark applied".

- **Searches** (`GET/POST /api/job-searches`, `PATCH/DELETE /api/job-searches/[id]`): `{query, location, remote, sources, companies: [{ats, slug}], daily}`. `POST /api/job-searches/[id]/run` → `202 {runId}` (worker, no LLM; `JOB_SEARCH_DAILY_CAP` per user, default 30). `GET /api/job-searches/[id]/results` → `{matches, running, total, shown, hidden, facets, undated, currency}`, best first (`sort=newest` for newest), at most 300. Filters: `status` (new | saved | dismissed | applied; without it, dismissed matches are hidden), `postedWithin` (1 | 3 | 7 | 30 days), `q` (text), `salaryMin` / `salaryMax` with `currency` (ISO code; defaults to the most common currency in the results), `workMode` (remote,hybrid,onsite), `seniority` (entry,mid,senior,lead), `yearsMax` (experience asked), `minFit` (0-100). Salary, work mode, seniority and experience are read from each listing without an LLM; a listing that doesn't state a filtered one is dropped and counted in `hidden`, unless `unknown` (salary,workMode,seniority,years) keeps it. `facets` gives per-option counts against the other active filters. `daily: true` searches rerun every morning (06:00), and the same job purges cached listings older than 45 days.
- **Fit score** (0-100, no LLM): 60% skill coverage, 40% embedding similarity (local MiniLM) between your resume and the listing, lowered when the listing asks for much more experience or seniority than your resume shows. Only skill-like terms count (a small local skills lexicon with aliases, your resume's own skills, and tool names written like AWS / gRPC that your resume mentions), never filler words; skills in nice-to-have lines weigh half, skills in the title 1.5x. A strong frontend resume scores ~65-90 against real React listings and under 20 against unrelated jobs. `reasons` says what matched; `missing` lists named skills the listing asks for that your resume doesn't show. The same job from several sources is shown once (normalized company + title + location; company boards win).
- **Save / dismiss** (`PATCH /api/job-matches/[listingId] {status}`): `saved` (or `applied`) adds it to the job tracker with company, role, link and the job text, and returns `applicationId`.
- **Apply prep** (`POST /api/applications/[id]/prepare` → `202 {id}`, poll `GET …/prepare`; `APPLY_PREP_DAILY_CAP` per user, default 10): one LLM call writes a cover letter and 4-6 likely screening answers from your resume and the listing only. Any sentence that adds a number or a name that is in neither is dropped, and gaps read `[add detail]`. A second call reuses resume tailoring to save a tailored copy, linked to the application. `POST /api/applications/[id]/mark-applied` sets status `applied` and `appliedAt`.

| Source | Kind | Notes (verified live 2026-12-08) |
|---|---|---|
| Greenhouse / Lever / Ashby | company boards | Public posting APIs, per company you add (`boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true`, `api.lever.co/v0/postings/<slug>?mode=json`, `api.ashbyhq.com/posting-api/job-board/<slug>`). |
| Remotive | API | Remote only. The public API returns its ~15 newest jobs (24 h delayed) and ignores `search`. Its terms: link back and name Remotive, max ~4 fetches a day (Primer caches 6 h). |
| Remote OK | API | Remote only, ~100 newest. Its terms: name Remote OK and link back (`source` + `url` are kept on every listing). |
| Arbeitnow | API | 300 newest, mostly Germany/Europe; no query parameter. |
| HN "Who is hiring" | API (Algolia) | This month's thread; company, role and location are read from each top-level post's first line, so some fields can be wrong. |
| Adzuna | API, key | Set `ADZUNA_APP_ID`/`ADZUNA_APP_KEY` (free at developer.adzuna.com). The country comes from the location (India = `in`, default `us`). Descriptions are short snippets. Off without keys. |
| LinkedIn / Indeed / Glassdoor | scraper, opt-in | See below. Off by default, owner only. |

Feed-style sources are fetched once and filtered per search. Every source is cached about 6 hours, requests to one host are spaced at least 1 s apart, and each has a timeout.

**Opt-in scraper (owner only).** LinkedIn, Indeed and Glassdoor **forbid scraping in their terms**, and they can block the IP address it runs from (your home connection). Use it at your own risk, for personal low-volume use only. It is a small sidecar (`jobspy/`, [python-jobspy](https://pypi.org/project/python-jobspy/) 1.5.0) with no published port; only the worker can reach it. It runs at most one search per minute and returns at most 30 results per site. To enable it: set `ENABLE_JOBSPY=true` and `JOBSPY_URL_DOCKER=http://jobspy:8000`, then add `--profile jobs`. Other users can never select it.

## Applications, resume tailoring and interview prep

- **Interview prep** (`POST /api/interview-prep {jobText?, resume?: "saved" | {text}, level?}` → `201 {goalId, runId}`): makes an `interview` goal (a private snapshot of the job and resume text) and runs normal research for the job's skills (shared learning cards). The same run then writes 8-25 likely questions in 1-2 batched LLM calls inside `MAX_LLM_CALLS`: technical (grounded in curated interview banks and researched items, listed as `sources`), system design (mid/senior roles or jobs about architecture/scale), role, behavioral and, with a resume, resume questions. Behavioral/resume answer outlines may only use facts from your resume: an outline bullet that adds a number or name the resume lacks is dropped, and with no evidence the outline says "Prepare a story about …". Missing categories are filled with fixed questions, never invented experience. Questions live in a **private** table (`interview_questions`), never in the shared library or anyone's search. They appear in the feed after their topic's cards (`{kind: "question"}`) and at `GET /api/goals/[id]/questions?category=`; answering `confident` / `practice_again` (`POST /api/interactions {goalId, questionId, kind}`) counts toward topic mastery.
- **Resume tailoring** (`POST /api/resume/tailor {goalId? | jobText?}` → `202 {id}`, poll `GET /api/resume/tailor/[id]`; `TAILOR_DAILY_CAP` per user, default 10): one worker LLM call rewrites the summary and bullets to surface the job's keywords where the resume already supports them. Every rewrite is checked: one that introduces a number, a capitalized name or a job tool that isn't in your resume is dropped. Result: `scoreBefore/scoreAfter` (the deterministic matcher), `skillsToAdd` (evidenced in your resume, missing from Skills), `gaps` (required by the job, not evidenced: learn them, don't claim them). `POST /api/resume/tailor/[id]/apply {accept, summary, skills, name?}` saves a **copy** (`/api/resume/versions`); the master resume is never changed.
- **Job tracker**: `GET/POST /api/applications`, `PATCH/DELETE /api/applications/[id]` (company, role, url, status saved/applied/interviewing/offer/rejected, notes, `interviewAt`, `followUpAt`, its goal and tailored resume). Becoming `applied` sets `appliedAt` and a follow-up 7 days later; moving to any other status clears the follow-up. Every status change, note edit, scheduled interview, apply prep and mark-applied is logged: `GET /api/applications/[id]/events` → `{events}` (oldest first).
- **Tests** (no LLM): `POST /api/tests {goalId, kind: topic|interview|mixed|aptitude, count 5-30, durationMin 5-120}` → `201 {attempt}` draws the goal's quiz MCQs (and, for job and interview goals, its interview questions as open items), balanced across topics, weakest topics first. Aptitude questions (quant: percentages, profit/loss, interest, ratio, speed, time and work, averages, series; logical: letter series, coding-decoding, blood relations, directions) are generated without an LLM, so every answer is computed; `aptitude` tests use only them, and topic/mixed tests add them when the role's blueprint has an aptitude round (e.g. fresher software roles in India); `422 {code: "not_enough_questions", available}` under 5. Answers, explanations and outlines are only returned after `POST /api/tests/[id]/submit {answers: [{questionId, choiceIndex? | selfRating?: got_it|partly|missed}]}` (once; `409` after). Score: MCQ right = 1, got_it = 1, partly = 0.5, missed/unanswered = 0, with `perTopic`; late submits are accepted and flagged `overtime`. Results feed mastery (MCQs as quiz answers, open items as confident / practice again). `GET /api/tests?goalId=`, `GET /api/tests/[id]`. More MCQs: `POST /api/goals/[id]/questions/generate` → `202 {id}` (worker, one LLM call, up to 10 grounded MCQs from the goal's stored items, same grounding check as research quizzes; `QUESTION_GEN_DAILY_CAP` per user, default 5), poll `GET` on the same path.
- **Dashboard**: `GET /api/dashboard` → learning (mastery, due reviews, next topic), interview practice, applications (by status, follow-ups due, upcoming interviews), job matches, resume bullet strength and latest tests, in one round trip of parallel queries.
- **Mock interview** (`/mock`): written answers scored by the worker on five skills, each 0-5 (0 = not attempted), plus a 0-100 total and one follow-up question. A total of 76 or more marks a question as confident.
- **Stories** (`/stories`): your STAR stories (situation, task, action, result), drafted from your resume or written yourself, with optional metrics. Mock uses them to pick behavioral questions and as background when scoring.
- **Board** (`/board`): saved feed cards (Explore later included) and free notes in To explore / In progress / Done, each with an autosaved note and comments. `GET /api/board?filter=all|saved|liked|notes`, `PUT /api/board/items/[itemId]`, `POST /api/board/notes`, `PATCH/DELETE /api/board/entries/[id]`, `GET/POST /api/board/entries/[id]/comments`, `DELETE /api/board/comments/[id]`.

## Profiles: LinkedIn, Naukri, Indeed, GitHub and 15 more

Your own job-platform profiles, checked against what recruiters actually filter on. Rules and sources: [docs/PLATFORM-PROFILES.md](docs/PLATFORM-PROFILES.md). You paste a link to your own profile, or paste or upload it. Profiles are private.

- **Platform registry** (`src/lib/platforms.ts`): one typed entry per platform (LinkedIn, Naukri, Indeed, Glassdoor, Wellfound, YC Work at a Startup, foundit, Instahyre, Cutshort, Hirist, Internshala, Unstop, GitHub, Kaggle, LeetCode, HackerRank, Dribbble, Behance, Upwork) with its fields and limits, rules (a generic check + why + source + fix), import formats and why it matters. Checks, rewrites and imports run from the entry; no code is per platform. `GET /api/platforms?roleFamily&region` → `{platforms: [{id, name, url, category, whyItMatters, relevance: core|useful|optional}]}` ranked for your career profile; `GET /api/platforms/[id]` → the entry for rendering (fields, rule summaries, import formats).
- **Add a platform:** add one entry to `REGISTRY` in `src/lib/platforms.ts` (fields with limits, rules from the generic check set) and a rule table with sources to `docs/PLATFORM-PROFILES.md`. The registry property tests check the entry (fields, limits, templates, every rule id documented, empty fails / complete passes, rewrite limits). No migration or route change is needed.
- **Profile** (`GET/PUT /api/platform-profiles/[id]`, any registry id, 404 otherwise): `{headline, about, experience: [{title, company, dates, description}], skills, location, openToWork, extras}`; one per platform. `extras` holds the entry's other fields (e.g. Naukri `noticePeriod`, LinkedIn `customUrl`, Indeed `searchable`, GitHub `pinned`).
- **Import** (`POST …/[platform]/import`, multipart `file` = a `.txt` of pasted profile text, or LinkedIn's "Save to PDF" export where the entry declares `linkedin-pdf` → `202 {id}`; poll `GET …/import/[id]` → `{status, draft?, warnings}`): LinkedIn's section headings (Contact, Top Skills, Languages, Certifications, Summary, Experience, Education; grouped roles; page footers) and `Label: value` fields are parsed without a model, plus any `Label: value` line naming one of the entry's fields. Only text left over goes to one worker LLM call, and only values whose words are in your file are kept. The draft is saved only by your `PUT`.
- **Import from a link** (`POST …/[platform]/import-link {url}` → `202 {id}`, then the same import as a file): Primer reads your public profile page. Only that platform's own site is ever requested (its registry domain over https, redirects re-checked), so a link can't point the server anywhere else. GitHub goes through its public API (bio, location, website, top repositories, profile README); other sites get a plain fetch, then a rendered page (the crawl4ai sidecar, else headless Chromium: `CHROME_PATH`, set in the Docker image). A page behind a sign-in wall answers `422 login_wall` with the platform's export route instead (for LinkedIn: More → Save to PDF). Reading public pages may be against a site's terms; it is your own profile, read once, on request.
- **Checks** (`GET …/[platform]/checks?goalId=`, no LLM): `{score, items: [{id, label, status, why, fix}], searchKeywords: [{term, inProfile, where}], consistency: [{field, resume, profile, issue}]}`. The entry's rules, grouped into items: limits (e.g. LinkedIn headline 220, Naukri 50-250, GitHub bio 160), target title and job skills in the right fields, platform switches (Open to Work, searchable, Hire Me), freshness, and titles/companies/dates against your saved resume. Each `why` cites a rule id from the doc.
- **Rewrite suggestions** (`POST …/[platform]/rewrite {goalId?}` → `202 {id}`; `GET …/rewrite[?id=]`; `PROFILE_REWRITE_DAILY_CAP` per user, default 10): one worker LLM call → 3 headlines within the platform's limits, a first-person About (hook, a real result from your resume, keywords, call to action), better role descriptions, skills to add (only ones your resume shows) and an order, all within the entry's field limits. Any sentence or headline with a number, name or skill that is not in your resume or profile is dropped; gaps read `[add detail]`.

## Learning feed: how research works

1. **Goal.** You write a goal ("Learn RAG for LLM apps"), your level, and minutes per day.
2. **Research** is the only step that calls an LLM. A budget-capped agent:
   - plans up to 6 topics with search phrases (1 call, skipped on later runs once a plan exists),
   - retrieves what the library already has for each topic (vector similarity plus a full-text match),
   - fetches only for topics that are still thin, from every enabled source: arXiv, Hacker News, and optionally YouTube, SearXNG, and crawl4ai for full page text,
   - keeps relevant items per topic and drops near-duplicates,
   - re-searches still-thin topics once with new phrases (reflect step),
   - summarizes in batches and writes recall quizzes. A model summary that shares too few words with its source is replaced by an extract of the source. A quiz is dropped when its correct answer shares no keyword with the source.

   Every run records rounds, per-topic coverage before and after, LLM calls, and tokens.
3. **Feed** makes no LLM calls. Stored items are ranked by relevance, freshness, quality, your likes and skips per format, and weak topics, with similar items spread apart. After every 5 cards a quiz is shown when one is available: first about an item from an earlier session, otherwise about a card you just read. After 20 cards the session ends.

Cost levers: library-first retrieval, a shared corpus across goals, a 7-day search cache, relevance filtering before summarization, short inputs (abstracts, snippets, at most 1,500 characters of page text), batching, a cap on model calls per run (`MAX_LLM_CALLS`; provider retries not counted), one research run per goal at a time, a per-goal cooldown, and a daily run cap.

## Curated library (no LLM)

On first start the worker indexes resource links from these lists and checks them weekly for new links. For each link it stores the title, the section it sits in, and, only for lists that carry a license, the short description next to it, along with that license and attribution.

free-programming-books (subjects, courses), build-your-own-x, coding-interview-university, system-design-primer, awesome-python, the-book-of-secret-knowledge, ossu/computer-science, awesome-llm-apps, tech-interview-handbook, free-for-dev, papers-we-love, every-programmer-should-know, awesome-interview-questions, ai-engineering-from-scratch, 30-Days-Of-Python, Best-websites-a-programmer-should-visit, and the interview banks kdn251/interviews (MIT), Olshansk/interview (WTFPL), awesome-data-analysis (CC0). `npm run sync-curated -- owner/repo` indexes a newly added list without waiting for the weekly sync. (b7leung/MLE-Flashcards, GPL-3.0, is not indexed: its cards are PowerPoint decks and its README has no link list.)

**freeCodeCamp practice (BSD-3-Clause):** every workshop, lab and legacy challenge set of the English curriculum is indexed as a *practice* card (title, certification > block path, a link to its first challenge on freecodecamp.org; no challenge text). The feed shows at most one per topic, after the example card, and only when it closely matches the topic. `npm run sync-curated -- freecodecamp` indexes it on its own.

**3Blue1Brown videos (no API key):** every video listed in [3b1b/captions](https://github.com/3b1b/captions) is indexed for matching. The transcript only shapes the search vector and is never stored or shown; the feed plays the official YouTube embed.

## Sources and compliance

- **arXiv:** one request at a time, at least 3 seconds apart, per worker. Metadata (CC0) only. Items link to the arXiv abstract page; PDFs are never downloaded or stored. Thank you to arXiv for use of its open access interoperability. Primer is not endorsed by arXiv.
- **YouTube** (optional, your own key): official embeds only (`youtube-nocookie.com`, no autoplay). A daily job deletes YouTube API items older than 30 days and search-cache entries older than 7 days.
- **Web pages** (optional crawl4ai): robots.txt is honoured, and only public `http(s)` hosts are fetched.
- **Curated lists:** see above. Nothing is copied from lists without a license.
- **Accounts:** email + password ([Better Auth](https://better-auth.com), sessions in Postgres). Every goal, progress, resume and research run belongs to one user; the content library, deep-dive articles and animations are shared. Compose binds every port to `127.0.0.1`; share it only through the tunnel below.

## Your data

**Manage your data.** Settings shows what is stored and cleans up cards no goal uses. Each goal's three-dot menu can reset progress or delete the goal.

All JSON in, JSON out (`POST` bodies need `content-type: application/json`, else 415); errors are `{error, code}`. Every `/api/*` route except `/api/auth/*` and `/api/me` needs a session: `401 {error: "Please sign in.", code: "unauthenticated"}`.

| Endpoint | Does |
|---|---|
| `DELETE /api/goals/[id]` | Deletes the goal (its links, runs, progress, topic animations), then garbage-collects. `{ok, freed: {items, deepdives, animations, bytes}}` |
| `POST /api/goals/[id]/reset` | Clears that goal's progress (views, likes, quiz answers, mastery); cards stay. `{ok}` |
| `GET /api/me` | `{user: {id, email, name, role} \| null}` (never 401) |
| `GET /api/storage` | Your own counts `{goals, items, curatedItems, deepdives, animations}`; the owner also gets `mediaBytes, dbBytes` |
| `POST /api/storage/cleanup` | Owner only (others 403). Garbage collection: non-curated items no goal uses (with their deep dives, quizzes, animations, MP4s), animations with no goal or item, search cache > 7 days, research runs > 90 days (each goal's latest kept). `{ok, freed: {items, deepdives, animations, cacheRows, runs, bytes}}` |
| `POST /api/data/wipe` `{"confirm": "DELETE MY DATA"}` | Removes **your** data (goals, progress, resumes, profiles, applications, job searches, stories, mock interviews, Board and runs), then garbage-collects content nobody else uses. Other users and the curated library stay. |

GC is one SQL function (`primer_gc()`, `db/012`) plus an orphaned-MP4 sweep; the worker also runs it daily at 04:00. `freed.bytes` is the size of the removed rows and files; Postgres reuses the space after autovacuum. In Docker the app mounts media read-only, so it hands MP4 deletion to the worker (`media-gc` job).

## Share it

Current public link (and automatic recovery if Cloudflare dropped the quick tunnel): `./scripts/tunnel-url.sh`. Quick-tunnel links can change at any time; set `TUNNEL_TOKEN` for a permanent one.

Primer runs on this machine; a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) gives it a public https URL without opening a port. **The worker (research, tailoring, scoring) runs on this machine: keep it awake and plugged in** (e.g. `caffeinate -dims` in a terminal, or System Settings → Battery → prevent sleep), or friends' jobs will sit in the queue.

1. In `.env`:
   - `BETTER_AUTH_SECRET` (required): `openssl rand -base64 32`. Changing it signs everyone out.
   - `OWNER_EMAIL`: your email. The first account with it becomes the owner and receives the goals, progress and resume made before accounts existed. Only the owner can run global cleanup.
   - `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`: adds **Continue with Google** to sign-in and sign-up. In Google Cloud Console → APIs & Services → Credentials, create an OAuth client ID (type *Web application*) with the authorized redirect URI `<PUBLIC_URL>/api/auth/callback/google` (add `http://localhost:3000/api/auth/callback/google` for local use), then `docker compose up -d app`. Google accounts follow the same rules: unverified (bring their own AI) when `INVITE_CODE` is set, unless they enter the code later or use `OWNER_EMAIL`; an existing account with the same Google-verified email can sign in with Google too.
   - `AI_WHEN_ACTIVE=true` (host worker on a Mac): your engine only runs while you're at that Mac (keyboard or mouse used within `AI_IDLE_MINUTES`, default 15). Otherwise the site keeps working and AI features answer `503 ai_paused`; scheduled AI work waits too, so your subscription is never used while you're away. Users with their own AI aren't affected.
   - `INVITE_CODE`: any phrase. People who sign up with it are **verified** and use your AI engine. Anyone else can still sign up without it: their account is **unverified**, everything works except the AI features, which run on an AI they connect themselves in **Settings > AI engine** (a hosted API from a fixed list: Anthropic, Gemini, OpenAI, xAI, Groq, OpenRouter; never your Ollama or CLI logins; the key is encrypted like yours). A wrong code is refused (`403 invite_required`), and an unverified user can enter the code later in Settings. Empty = everyone is verified and uses your engine.
   - `PUBLIC_URL`: your named-tunnel URL (step 3b). Leave empty for quick tunnels.
   - Optional caps: `MAX_GOALS_PER_USER` (20), `RESEARCH_DAILY_CAP` and `DEEPDIVE_DAILY_CAP` (per user), `POST_RATE_PER_MIN` (per IP).
2. Start: `docker compose --profile app --profile tunnel up -d --build`, then open the URL and sign up with `OWNER_EMAIL` first.
3. The URL:
   - **a. Quick tunnel (testing):** leave `TUNNEL_TOKEN` empty. The URL is a random `https://<words>.trycloudflare.com`: `docker compose logs tunnel | grep trycloudflare`. It changes every time the tunnel restarts, no Cloudflare account needed.
   - **b. Named tunnel (your own domain, stable):** in the Cloudflare dashboard (domain on Cloudflare) go to Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared; copy the token into `TUNNEL_TOKEN`. Add a public hostname, e.g. `primer.example.com`, service `HTTP` → `app:3000`. Set `PUBLIC_URL=https://primer.example.com`, then `docker compose --profile app --profile tunnel up -d` again.
4. On a phone, open the URL and sign in. **iPhone/iPad:** Safari → Share → *Add to Home Screen*. **Android:** Chrome → ⋮ → *Add to Home screen* (or *Install app*). It opens full-screen like an app.

Security notes: sessions are http-only cookies (`Secure` over https), auth endpoints are rate-limited by Better Auth, and writes to `/api/*` are limited per IP. The app port stays bound to `127.0.0.1`; only the tunnel reaches it.


**Free fixed link from your Mac: Tailscale Funnel.** One permanent `https://<name>.<tailnet>.ts.net` address that anyone can open while your Mac is awake (no Tailscale needed on their side, no domain):

```bash
brew install tailscale
tailscaled --tun=userspace-networking --statedir=~/.local/share/tailscale --socket=~/.local/share/tailscale/tailscaled.sock &   # or a launchd agent, so it starts at login
tailscale --socket=~/.local/share/tailscale/tailscaled.sock up --hostname=primer          # sign in once
tailscale --socket=~/.local/share/tailscale/tailscaled.sock funnel --bg 3000              # approve Funnel once; the setting persists
```

Then set `PUBLIC_URL=https://primer.<tailnet>.ts.net` in `.env` and `docker compose up -d app`. With `AI_WHEN_ACTIVE=true` and the host worker installed (`scripts/install-host-worker.sh`), AI runs only while you're at the Mac; when it sleeps or is off, the site is offline.

## Tests

```bash
docker compose up -d db         # every test run needs it, unit tests too (test/global-setup.ts makes a fresh primer_test database)
npm run typecheck
npm test                        # unit + integration: mock LLM, fake embeddings
EMAIL=… PASSWORD=… npm run audit:layout   # every page at four widths against a running app; fails on overlap, overflow, clipped text
node e2e/smoke.mjs              # real browser run against a running app + worker
```

`e2e/smoke.mjs` needs Google Chrome installed and a working LLM provider, and uses one research run from the daily cap. Set `BASE` to target another URL (default `http://localhost:3000`).

**Checks before push and in CI (no LLM).** `npm install` turns on `.githooks/pre-push`, which runs a [gitleaks](https://github.com/gitleaks/gitleaks) secret scan of the commits you're pushing (if gitleaks is installed), `npm run typecheck`, and `npm test` when the test database is up (otherwise it skips the tests and says so). Skip it once with `git push --no-verify`. GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, the tests against Postgres and `next build` on every pull request and push to main, and scans the full history for secrets.

**Walkthrough video.** `node e2e/record-howto.mjs` records the clips against a running app as a seeded user (see the top of the file), and `node e2e/walkthrough.mjs` edits them into `docs/media/walkthrough.mp4` (needs ffmpeg and Chrome). Captions, chapter order and zoom targets are in `walkthrough.mjs`; a zoom only runs while the page is still, so it never stays on screen through a scroll. The music is an ambient bed the script synthesizes; `MUSIC=<audio file>` uses your own track instead.

## Credits

UI rules: [anti-slop](https://github.com/miqdadbadjuber/anti-slop) (MIT, vendored in `docs/`). Embeddings: all-MiniLM-L6-v2 via transformers.js.

## License

AGPL-3.0. If you modify Primer and let others use it over a network, you must offer those users the source of your version (AGPL-3.0 §13).
