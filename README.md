# Primer

Tell it what you want to learn. It researches real sources once, then turns them into a feed you swipe through, with recall quizzes and a session that ends on purpose. Self-hosted, open source, runs on a local model or your own API key.

## How it works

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

free-programming-books (subjects, courses), build-your-own-x, coding-interview-university, system-design-primer, awesome-python, the-book-of-secret-knowledge, ossu/computer-science, awesome-llm-apps, tech-interview-handbook, free-for-dev, papers-we-love, every-programmer-should-know.

**3Blue1Brown videos (no API key):** every video listed in [3b1b/captions](https://github.com/3b1b/captions) is indexed for matching. The transcript only shapes the search vector and is never stored or shown; the feed plays the official YouTube embed.

## Run it

Requirements: Docker, plus either [Ollama](https://ollama.com) or an API key.

```bash
cp .env.example .env            # choose LLM_PROVIDER
ollama pull qwen3:4b            # if LLM_PROVIDER=ollama
docker compose --profile app up --build                    # db + app + worker on http://localhost:3000
```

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

`LLM_PROVIDER` = `ollama` (default, free, local) | `anthropic` | `google` | `openai-compatible` (Groq, OpenRouter, or a local llama.cpp `llama-server`) | `mock` (tests). Only the research worker calls the model. The web app never calls it directly; it only queues research runs.

## Sources and compliance

- **arXiv:** one request at a time, at least 3 seconds apart, per worker. Metadata (CC0) only. Items link to the arXiv abstract page; PDFs are never downloaded or stored. Thank you to arXiv for use of its open access interoperability. Primer is not endorsed by arXiv.
- **YouTube** (optional, your own key): official embeds only (`youtube-nocookie.com`, no autoplay). A daily job deletes YouTube API items older than 30 days and search-cache entries older than 7 days.
- **Web pages** (optional crawl4ai): robots.txt is honoured, and only public `http(s)` hosts are fetched.
- **Curated lists:** see above. Nothing is copied from lists without a license.
- **Single-user local mode:** there is no authentication. Compose binds every port to `127.0.0.1`; don't expose the app to the internet as is.

## Tests

```bash
npm test                        # unit + integration: mock LLM, fake embeddings; uses the dev database (db container)
node e2e/smoke.mjs              # real browser run against a running app + worker
```

`e2e/smoke.mjs` needs Google Chrome installed and a working LLM provider, and uses one research run from the daily cap. Set `BASE` to target another URL (default `http://localhost:3000`).

## Credits

UI rules: [anti-slop](https://github.com/miqdadbadjuber/anti-slop) (MIT, vendored in `docs/`). Embeddings: all-MiniLM-L6-v2 via transformers.js.

## License

AGPL-3.0. If you modify Primer and let others use it over a network, you must offer those users the source of your version (AGPL-3.0 §13).
