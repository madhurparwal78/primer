// Records the README "How to use" clips against a RUNNING app. Never touches the wipe button.
// Usage: GOAL=<existing goal id> ITEM=<item with a ready article> node e2e/record-howto.mjs   -> /tmp/primer-rec/*.webm
// Clip (a) creates a throwaway goal, waits for its research, then deletes it through the goal menu.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const { GOAL, ITEM } = process.env;
const OUT = "/tmp/primer-rec";
// CLIPS=feed,settings re-records only those; DELETE_GOAL=<id> deletes a goal left by an earlier (a) run.
const CLIPS = (process.env.CLIPS ?? "create-goal,feed,go-deeper,settings").split(",");
const MOBILE = { width: 412, height: 915 };
const DESKTOP = { width: 1280, height: 800 };
mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const browser = await chromium.launch({ channel: "chrome" });

// A visible pointer so taps and clicks read in the recording.
const pointer = () => addEventListener("DOMContentLoaded", () => {
  const d = document.createElement("div");
  d.style.cssText = "position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgb(20 20 20/.35);border:2px solid #fff;pointer-events:none;left:-40px;top:-40px;transition:transform .12s";
  document.documentElement.append(d);
  addEventListener("mousemove", (e) => { d.style.left = `${e.clientX}px`; d.style.top = `${e.clientY}px`; }, true);
  addEventListener("mousedown", () => { d.style.transform = "scale(.7)"; }, true);
  addEventListener("mouseup", () => { d.style.transform = ""; }, true);
});

async function record(name, viewport, fn) {
  if (!CLIPS.includes(name)) return undefined;
  log("recording", name);
  const ctx = await browser.newContext({ viewport, recordVideo: { dir: OUT, size: viewport } });
  // Feed dwell/skip signals would land on real data; the clips only need the UI.
  await ctx.route("**/api/interactions", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.addInitScript(pointer);
  const page = await ctx.newPage();
  let result;
  try { result = await fn(page); } finally {
    const v = page.video();
    await ctx.close();
    await v.saveAs(`${OUT}/${name}.webm`);
    await v.delete();
  }
  log("saved", `${OUT}/${name}.webm`);
  return result;
}
const tap = async (page, loc) => { await loc.scrollIntoViewIfNeeded(); await loc.hover(); await page.waitForTimeout(250); await loc.click(); };

// (a) create a goal and watch research start
const created = await record("create-goal", DESKTOP, async (page) => {
  await page.goto(BASE);
  await page.waitForTimeout(900);
  const input = page.getByTestId("goal-title-input");
  await tap(page, input);
  await input.pressSequentially("How bees make honey", { delay: 70 });
  await page.waitForTimeout(500);
  await tap(page, page.getByTestId("create-goal"));
  await page.waitForURL(/\/goals\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByTestId("research-progress").waitFor({ timeout: 30_000 });
  for (let i = 0; i < 16; i++) { await page.waitForTimeout(1000); if (i % 5 === 0) log("  stage", await page.getByTestId("research-progress").getAttribute("data-stage")); }
  return new URL(page.url()).pathname.split("/").pop();
});

// (b) swipe the feed: lesson step-through, Got it, a quiz, Visualize
await record("feed", MOBILE, async (page) => {
  await page.goto(`${BASE}/goals/${GOAL}/feed?review=1`);
  await page.getByTestId("feed-card").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const done = { lesson: false, quiz: false, viz: false };
  for (let n = 0; n < 30 && !(done.lesson && done.quiz && done.viz); n++) {
    const idx = await page.evaluate(() => { const f = document.querySelector("[data-testid=feed]"); return Math.round(f.scrollTop / f.clientHeight); });
    const card = page.locator(`[data-idx="${idx}"]`);
    if (!done.lesson && await card.getByTestId("next-point-btn").count()) {
      while (await card.getByTestId("next-point-btn").count()) { await tap(page, card.getByTestId("next-point-btn")); await page.waitForTimeout(1300); }
      await tap(page, card.getByTestId("got-it-btn"));
      await page.waitForTimeout(1600);
      done.lesson = true;
    } else if (!done.quiz && await card.getByTestId("quiz-choice-0").count()) {
      await page.waitForTimeout(1500);
      await tap(page, card.getByTestId("quiz-choice-1"));
      await card.getByTestId("quiz-result").waitFor({ timeout: 10_000 });
      await page.waitForTimeout(2500);
      done.quiz = true;
    } else if (!done.viz && await card.getByTestId("visualize-btn").count()) {
      await tap(page, card.getByTestId("visualize-btn"));
      await page.waitForTimeout(5500);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(800);
      done.viz = true;
    } else await page.waitForTimeout(900);
    await page.keyboard.press("j");
    await page.waitForTimeout(1100);
  }
  log("  feed covered", JSON.stringify(done));
});

// (c) Go deeper: the article with its slideshow
await record("go-deeper", MOBILE, async (page) => {
  await page.goto(`${BASE}/learn/${ITEM}?goal=${GOAL}`);
  await page.getByTestId("article-title").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.getByTestId("watch-player").scrollIntoViewIfNeeded();
  for (let i = 0; i < 3; i++) { await tap(page, page.getByTestId("slide-next")); await page.waitForTimeout(2000); }
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 380); await page.waitForTimeout(700); }
  await page.waitForTimeout(800);
});

// (d) Settings: storage and clean up (wipe is shown, never pressed)
await record("settings", DESKTOP, async (page) => {
  await page.goto(`${BASE}/settings`);
  await page.getByTestId("storage-panel").locator("dd").first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1800);
  await tap(page, page.getByTestId("cleanup-btn"));
  await page.getByTestId("cleanup-result").filter({ hasText: /\S/ }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 250); await page.waitForTimeout(500); }
  await page.waitForTimeout(1500);
});

// Clean up clip (a): wait for its research to settle, then delete it through the goal menu (proves delete works).
const created2 = created ?? process.env.DELETE_GOAL;
if (!created2) { await browser.close(); process.exit(0); }
log("waiting for research on", created2);
for (const deadline = Date.now() + Number(process.env.WAIT_MS ?? 120_000); Date.now() < deadline; await new Promise((r) => setTimeout(r, 10_000))) {
  const s = (await (await fetch(`${BASE}/api/goals/${created2}`)).json()).runs?.[0]?.status;
  log("  run", s);
  if (s !== "queued" && s !== "running") break;
}
const ctx = await browser.newContext({ viewport: DESKTOP });
const page = await ctx.newPage();
await page.goto(`${BASE}/goals/${created2}`);
await page.getByTestId("goal-menu").click();
await page.getByTestId("delete-goal").click();
await page.getByTestId("confirm-delete").click();
await page.waitForURL(`${BASE}/`, { timeout: 30_000 });
await page.getByTestId("home-notice").waitFor();
log("deleted:", await page.getByTestId("home-notice").textContent());
const gone = (await (await fetch(`${BASE}/api/goals/${created2}`)).status) === 404;
log("goal returns 404 after delete:", gone);
await browser.close();
