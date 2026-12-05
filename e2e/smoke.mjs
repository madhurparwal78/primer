// End-to-end smoke test against a RUNNING app + worker (real pipeline, no stubs).
// Usage: BASE=http://localhost:3000 node e2e/smoke.mjs   (uses the system Chrome; no browser download)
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
  // 1. Create a goal through the form.
  await page.goto(BASE);
  const title = `Learn Kubernetes networking ${Date.now() % 10000}`;
  await page.getByTestId("goal-title-input").fill(title);
  await page.getByTestId("create-goal").click();
  await page.waitForURL(/\/goals\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  ok((await page.getByTestId("goal-title").textContent())?.includes("Kubernetes"), "goal created and goal page opened");

  // 2. Research (real worker + LLM). Double press must be blocked.
  await page.getByTestId("research-btn").click();
  ok(await page.getByTestId("research-btn").isDisabled(), "research button disabled while the run is active");
  // Fail fast if the API refused the run (cooldown / daily cap) instead of waiting for a run that never starts.
  const outcome = await Promise.race([
    page.getByTestId("run-status").filter({ hasText: /succeeded|failed/i }).waitFor({ timeout: 600_000 }).then(() => "done"),
    page.getByTestId("research-msg").waitFor({ timeout: 600_000 }).then(async () => `refused: ${await page.getByTestId("research-msg").textContent()}`),
  ]);
  ok(outcome === "done", `research accepted (${outcome})`);
  const status = await page.getByTestId("run-status").textContent();
  ok(/succeeded/i.test(status ?? ""), `research run succeeded (${status?.trim()})`);
  await page.screenshot({ path: `${SHOTS}/e2e-goal.png`, fullPage: true });

  // 3. Search (hybrid RAG, no LLM).
  await page.getByTestId("search-input").fill("kubernetes");
  await page.getByTestId("search-btn").click();
  await page.getByTestId("search-results").waitFor({ timeout: 30_000 });
  ok(true, "hybrid search returned a result list");

  // 4. Feed: view cards (dwell > 2s so they count as views), answer a quiz, reach the session end.
  await page.getByTestId("open-feed").click();
  await page.getByTestId("feed-card").first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/e2e-feed.png` });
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
  ok(quizzed, "a recall quiz appeared in the feed and was answered");
  await page.screenshot({ path: `${SHOTS}/e2e-end.png` });

  ok(errors.length === 0, `no console/page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} finally {
  await browser.close();
}
