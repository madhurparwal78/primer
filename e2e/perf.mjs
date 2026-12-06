// Render-performance probe against a RUNNING app. Usage: BASE=http://localhost:3000 GOAL=<id> ITEM=<id> node e2e/perf.mjs
// Reports JS bytes per route, time to first feed card, long tasks and dropped frames during a 20-card scroll.
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3000";
const GOAL = process.env.GOAL;
const ITEM = process.env.ITEM;
const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
// Fast scrolling would record "skip" events on real data; swallow interactions during the probe.
await ctx.route("**/api/interactions", (r) => r.fulfill({ status: 200, body: "{}" }));
await ctx.addInitScript(() => {
  window.__lt = [];
  new PerformanceObserver((l) => window.__lt.push(...l.getEntries().map((e) => e.duration))).observe({ type: "longtask", buffered: true });
});

const jsKB = (page) => page.evaluate(() => Math.round(performance.getEntriesByType("resource")
  .filter((r) => r.initiatorType === "script" || r.name.endsWith(".js")).reduce((s, r) => s + (r.encodedBodySize || r.transferSize || 0), 0) / 1024));

async function route(path, ready) {
  const page = await ctx.newPage();
  // Mobile-class CPU (4x slowdown) so long tasks show up on a fast dev machine.
  await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.CPU ?? 4) });
  const t0 = Date.now();
  await page.goto(BASE + path, { waitUntil: "load" });
  if (ready) await page.locator(ready).first().waitFor({ timeout: 60_000 });
  const ms = Date.now() - t0;
  await page.waitForTimeout(1500);
  const kb = await jsKB(page);
  const lt = await page.evaluate(() => [window.__lt.length, Math.round(window.__lt.reduce((a, b) => a + b, 0))]);
  console.log(`route ${path.padEnd(60)} js=${kb}KB ready=${ms}ms loadLongTasks=${lt[0]} (${lt[1]}ms)`);
  return page;
}

await (await route("/")).close();
await (await route("/settings")).close();
if (GOAL) await (await route(`/goals/${GOAL}`, "[data-testid=goal-title]")).close();
if (ITEM) await (await route(`/learn/${ITEM}?goal=${GOAL}`, "[data-testid=article-title], .article-wait")).close();
if (GOAL) {
  const page = await route(`/goals/${GOAL}/feed?review=1`, "[data-testid=feed-card]");
  const domCards = await page.locator("[data-testid=feed-card], [data-testid=session-end]").count();
  const domNodes = await page.evaluate(() => document.querySelector("[data-testid=feed]").getElementsByTagName("*").length);
  const iframes = await page.locator("iframe, video").count();
  await page.evaluate(() => { window.__lt = []; });
  // Count frames with requestAnimationFrame while paging through 20 cards.
  await page.evaluate(() => { window.__frames = []; let last = performance.now(); const f = (t) => { window.__frames.push(t - last); last = t; if (window.__run) requestAnimationFrame(f); }; window.__run = true; requestAnimationFrame(f); });
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => { const r = document.querySelector("[data-testid=feed]"); r.scrollBy({ top: r.clientHeight, behavior: "smooth" }); });
    await page.waitForTimeout(450);
  }
  const res = await page.evaluate(() => { window.__run = false; const f = window.__frames.slice(1); const dur = f.reduce((a, b) => a + b, 0);
    return { lt: window.__lt.length, ltMs: Math.round(window.__lt.reduce((a, b) => a + b, 0)), fps: Math.round(f.length / (dur / 1000)), janky: f.filter((x) => x > 50).length }; });
  console.log(`feed: mountedCards=${domCards} feedDomNodes=${domNodes} mediaEls=${iframes} scroll20=${Date.now() - t0}ms longTasks=${res.lt} (${res.ltMs}ms) fps=${res.fps} framesOver50ms=${res.janky}`);
}
await browser.close();
