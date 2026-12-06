// End-to-end smoke test against a RUNNING app + worker (real pipeline, no stubs).
// Usage: SMOKE_EMAIL=… SMOKE_PASSWORD=… BASE=http://localhost:3000 node e2e/smoke.mjs   (system Chrome; no browser download)
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS ?? "/tmp";
const errors = [];
// isVisible() is true for off-screen cards in a scroll container; the feed needs "is it on screen now".
const onScreen = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= -1 && r.top < innerHeight / 2 && r.height > 0; }).catch(() => false);
const ok = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok  ${msg}`); };

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));

try {
  // 0. Sign in (every page and API needs an account).
  const { SMOKE_EMAIL, SMOKE_PASSWORD } = process.env;
  if (!SMOKE_EMAIL || !SMOKE_PASSWORD) throw new Error("Set SMOKE_EMAIL and SMOKE_PASSWORD to an existing account.");
  await page.goto(`${BASE}/login`);
  await page.getByTestId("login-email").fill(SMOKE_EMAIL);
  await page.getByTestId("login-password").fill(SMOKE_PASSWORD);
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
  ok(true, `signed in as ${SMOKE_EMAIL}`);

  // 1. One-step create: the home input starts research automatically (autoResearch).
  await page.goto(BASE);
  const title = `Learn Kubernetes networking ${Date.now() % 10000}`;
  await page.getByTestId("goal-title-input").fill(title);
  await page.getByTestId("create-goal").click();
  await page.waitForURL(/\/goals\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  ok((await page.getByTestId("goal-title").textContent())?.includes("Kubernetes"), "goal created and goal page opened");

  // 2. Research (real worker + LLM) is already running; the secondary Research button must be blocked meanwhile.
  await page.getByTestId("research-progress").waitFor({ timeout: 30_000 });
  ok(await page.getByTestId("research-btn").isDisabled(), "research started automatically and Research more is disabled meanwhile");
  // Poll once a second: record each progress stage, fail fast if the API refused the run (cooldown / daily cap).
  const stages = [];
  let outcome = "timeout";
  for (const deadline = Date.now() + 600_000; Date.now() < deadline; await page.waitForTimeout(1000)) {
    const stage = await page.getByTestId("research-progress").getAttribute("data-stage", { timeout: 500 }).catch(() => null);
    if (stage && stages.at(-1) !== stage) stages.push(stage);
    if (await page.getByTestId("research-msg").isVisible()) { outcome = `refused: ${await page.getByTestId("research-msg").textContent()}`; break; }
    if (/succeeded|failed/i.test((await page.getByTestId("run-status").first().getAttribute("data-state").catch(() => "")) ?? "")) { outcome = "done"; break; }
  }
  ok(outcome === "done", `research accepted (${outcome})`);
  ok(stages.length >= 2, `progress tracker visible and data-stage changed (${stages.join(" > ")})`);
  const status = await page.getByTestId("run-status").first().getAttribute("data-state");
  ok(/succeeded/i.test(status ?? ""), `research run succeeded (${status?.trim()})`);
  await page.screenshot({ path: `${SHOTS}/e2e-goal.png`, fullPage: true });

  // 3. Search (hybrid RAG, no LLM) lives behind the search icon.
  await page.getByTestId("search-toggle").click();
  await page.getByTestId("search-input").fill("kubernetes");
  await page.getByTestId("search-btn").click();
  await page.getByTestId("search-results").waitFor({ timeout: 30_000 });
  ok(true, "hybrid search returned a result list");

  // 4. Feed: view cards (dwell > 2s so they count as views), answer a quiz, reach the session end.
  await page.getByTestId("open-feed").click();
  await page.getByTestId("feed-card").first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/e2e-feed.png` });
  const firstItem = await page.locator("[data-testid=feed-card][data-item-id]").first().getAttribute("data-item-id");
  ok((await page.getByTestId("like-btn").count()) > 0 && (await page.getByTestId("go-deeper-btn").count()) > 0, "feed cards carry the action rail (like, go deeper)");
  // Lesson: step through key points on the first on-screen card that has them, then press Got it.
  let lessoned = false;
  for (let i = 0; i < 8 && !lessoned; i++) {
    for (const c of await page.getByTestId("feed-card").all()) {
      if (!(await onScreen(c))) continue;
      const nexts = c.getByTestId("next-point-btn");
      if (!(await nexts.count()) && !(await c.getByTestId("got-it-btn").count())) break;
      const first = await c.getByTestId("key-point").textContent().catch(() => null);
      let steps = 0;
      while (await nexts.count()) { await nexts.click(); steps++; }
      const last = await c.getByTestId("key-point").textContent().catch(() => null);
      ok(steps === 0 || first !== last, `next-point stepped through ${steps + 1} key point(s)`);
      await c.getByTestId("got-it-btn").click();
      await c.getByRole("status").waitFor({ timeout: 5_000 });
      await page.screenshot({ path: `${SHOTS}/e2e-lesson.png` });
      lessoned = true;
      break;
    }
    if (!lessoned) { await page.waitForTimeout(2200); await page.keyboard.press("PageDown"); await page.waitForTimeout(400); }
  }
  ok(lessoned, "got-it recorded on a lesson card");
  let quizzed = false;
  for (let i = 0; i < 40; i++) {
    if (await onScreen(page.getByTestId("session-end"))) break;
    const quizCard = page.getByTestId("feed-card").filter({ has: page.getByTestId("quiz-choice-0") });
    const quizOnScreen = (await quizCard.count()) > 0 && (await Promise.all((await quizCard.all()).map(onScreen))).some(Boolean);
    if (!quizzed && quizOnScreen) {
      for (const c of await quizCard.all()) if (await onScreen(c)) { await c.getByTestId("quiz-choice-0").click(); break; }
      await page.getByTestId("quiz-result").waitFor({ timeout: 10_000 });
      quizzed = true;
      await page.screenshot({ path: `${SHOTS}/e2e-quiz.png` });
    }
    if (i === 1) await page.getByTestId("like-btn").first().click().catch(() => {});
    await page.waitForTimeout(2200);
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(400);
  }
  ok(await onScreen(page.getByTestId("session-end")), "feed ends on purpose with a session-end card");
  ok(await page.getByTestId("session-end").getByTestId("review-btn").isVisible(), "session end offers Review again");

  // 4b. Go deeper: the article is generated on first open (worker + LLM), then rendered with sources.
  const goalPath = new URL(page.url()).pathname.replace(/\/feed$/, "");
  await page.goto(`${BASE}/learn/${firstItem}?goal=${goalPath.split("/").pop()}`);
  await page.getByTestId("article-title").waitFor({ timeout: 480_000 });
  ok((await page.getByTestId("article-body").textContent())?.length > 200, `deep-dive article rendered (${(await page.getByTestId("article-title").textContent())?.trim()})`);
  ok(await page.getByTestId("article-sources").isVisible(), "article lists its sources");
  await page.getByTestId("watch-player").waitFor();
  const firstSlide = await page.getByTestId("slide-title").textContent();
  await page.getByTestId("slide-next").click();
  ok((await page.getByTestId("slide-title").textContent()) !== firstSlide, "Watch slideshow advances with Next");
  ok(!/\p{Extended_Pictographic}/u.test(await page.evaluate(() => document.body.innerText)), "no emoji in the article");
  await page.screenshot({ path: `${SHOTS}/e2e-article.png`, fullPage: true });
  ok(quizzed, "a recall quiz appeared in the feed and was answered");
  await page.screenshot({ path: `${SHOTS}/e2e-end.png` });

  // 5. Theme: pick Sepia from the header menu; it must survive a reload (applied before paint).
  await page.goto(BASE);
  await page.getByTestId("theme-switcher").click();
  await page.locator("label", { has: page.getByTestId("theme-option-daylight") }).click();
  await page.keyboard.press("Escape");
  await page.reload();
  ok((await page.evaluate(() => document.documentElement.dataset.theme)) === "daylight", "theme choice persists after reload");
  await page.getByTestId("theme-switcher").click();
  await page.locator("label", { has: page.getByTestId("theme-option-system") }).click();
  await page.keyboard.press("Escape");

  // 6. Resume: edit, autosave, preview, persisted on the server.
  // Single-user app: keep whatever resume the person had and put it back afterwards.
  const savedResume = (await (await page.request.get(`${BASE}/api/resume`)).json()).resume;
  await page.goto(`${BASE}/resume`);
  const who = `Smoke Tester ${Date.now() % 10000}`;
  await page.getByTestId("resume-name").fill(who);
  if (!(await page.getByTestId("resume-exp-title").count())) await page.getByTestId("resume-add-experience").click();
  await page.getByTestId("resume-exp-title").first().fill("Line cook");
  await page.getByTestId("resume-exp-company").first().fill("Corner Bistro");
  await page.getByTestId("resume-save-status").filter({ hasText: /^Saved/ }).waitFor({ timeout: 15_000 });
  ok((await page.getByTestId("resume-preview").textContent())?.includes(who), "resume autosaved and preview updated");
  await page.reload();
  ok((await page.getByTestId("resume-name").inputValue()) === who, "resume persisted on the server");
  await page.getByTestId("resume-match-btn").click();
  await page.getByTestId("resume-match-score").waitFor({ timeout: 30_000 });
  ok(true, `resume match score rendered (${(await page.getByTestId("resume-match-score").textContent())?.trim()})`);
  await page.screenshot({ path: `${SHOTS}/e2e-resume.png`, fullPage: true });
  if (savedResume) await page.request.put(`${BASE}/api/resume`, { data: savedResume, headers: { "content-type": "application/json" } });
  else await page.request.delete(`${BASE}/api/resume`);
  ok(JSON.stringify((await (await page.request.get(`${BASE}/api/resume`)).json()).resume) === JSON.stringify(savedResume ?? null), "original resume restored");

  // 7. Settings: storage counts load (the wipe control is checked for presence only, never pressed).
  await page.goto(`${BASE}/settings`);
  await page.getByTestId("storage-panel").locator("dd").first().waitFor({ timeout: 15_000 });
  ok(/Goals/.test((await page.getByTestId("storage-panel").textContent()) ?? ""), "settings page shows the storage panel with counts");
  ok(await page.getByTestId("wipe-btn").isDisabled(), "delete-all stays disabled until DELETE MY DATA is typed");
  await page.screenshot({ path: `${SHOTS}/e2e-settings.png`, fullPage: true });

  // 8. Delete the goal this test created through its overflow menu.
  await page.goto(`${BASE}${goalPath}`);
  await page.getByTestId("goal-menu").click();
  await page.getByTestId("delete-goal").click();
  await page.getByTestId("confirm-delete").click();
  await page.waitForURL(`${BASE}/`, { timeout: 30_000 });
  ok(!(await page.getByTestId("goal-item").filter({ hasText: title }).count()), "goal deleted from its overflow menu");

  ok(errors.length === 0, `no console/page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} finally {
  await browser.close();
}
