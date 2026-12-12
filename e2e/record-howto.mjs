// Records the walkthrough clips against a RUNNING app as a seeded user, then `node e2e/walkthrough.mjs` edits them into one video.
// Never presses destructive buttons.
// Usage: EMAIL=… PASSWORD=… GOAL=<interview goal id> APP=<saved application id> node e2e/record-howto.mjs -> /tmp/primer-rec/*.webm
// CLIPS=find-jobs,board re-records only those. Two-part clips (find-jobs, tailor-resume, profiles, interview-prep) write <clip>.1.webm
// and <clip>.2.webm: part 1 starts a search or model job, the wait happens off camera, part 2 shows the result; concatenate them when converting.
// Each <name>.trim holds the blank lead-in (seconds) to cut before converting.
// Optional: LEARN_GOAL (feed for learn-feed, default GOAL), ROLE/PLACE (typed into Search), AUTH (storageState file, RELOGIN=1 to refresh).
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const { EMAIL, PASSWORD, GOAL, APP } = process.env;
const LEARN_GOAL = process.env.LEARN_GOAL ?? GOAL;
const ROLE = process.env.ROLE ?? "Software engineer";
const PLACE = process.env.PLACE ?? "Bengaluru";
const OUT = "/tmp/primer-rec";
const AUTH = process.env.AUTH ?? `${OUT}/auth.json`;
const CLIPS = (process.env.CLIPS ?? "dashboard,find-jobs,track-and-apply,tailor-resume,profiles,trends,stories,interview-prep,board,learn-feed,settings").split(",");
const MOBILE = { width: 412, height: 915 };
const DESKTOP = { width: 1280, height: 800 };
mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: "chrome" });

// Sign in once through /login and reuse the session cookie for every clip.
if (!existsSync(AUTH) || process.env.RELOGIN) {
  if (!EMAIL || !PASSWORD) throw new Error("Set EMAIL and PASSWORD (or AUTH=<storageState file>).");
  const ctx = await browser.newContext({ viewport: DESKTOP });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByTestId("login-email").fill(EMAIL);
  await page.getByTestId("login-password").fill(PASSWORD);
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 });
  await ctx.storageState({ path: AUTH });
  await ctx.close();
  log("signed in as", EMAIL);
}
const api = async (path) => {
  const ctx = await browser.newContext({ storageState: AUTH });
  try { return await (await ctx.request.get(BASE + path)).json(); } finally { await ctx.close(); }
};
// The tracker card of APP, found by its company name.
const appCompany = APP ? (await api("/api/applications")).applications?.find((a) => a.id === APP)?.company ?? "" : "";
// Off-camera wait between the two parts of a clip.
async function until(what, fn, ms = 600_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(4000)) if (await fn().catch(() => false)) return log("  ready:", what);
  throw new Error(`timed out waiting for ${what}`);
}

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
  log("recording", name);
  const ctx = await browser.newContext({ viewport, storageState: AUTH, recordVideo: { dir: OUT, size: viewport } });
  // Feed dwell/skip signals would land on the demo data; the clips only need the UI.
  await ctx.route("**/api/interactions", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await ctx.addInitScript(pointer);
  const page = await ctx.newPage();
  // The video starts blank until the first page loads; <name>.trim holds those seconds so the converter can cut them.
  const t0 = Date.now();
  let lead = 0;
  page.on("load", () => { if (!lead && page.url().startsWith("http")) lead = (Date.now() - t0) / 1000; });
  let result;
  try { result = await fn(page); } finally {
    const v = page.video();
    await ctx.close();
    await v.saveAs(`${OUT}/${name}.webm`);
    await v.delete();
    writeFileSync(`${OUT}/${name}.trim`, String(lead));
  }
  log("saved", `${OUT}/${name}.webm`, `(cut first ${lead}s)`);
  return result;
}
const tap = async (page, loc) => { await loc.scrollIntoViewIfNeeded(); await loc.hover(); await page.waitForTimeout(300); await loc.click(); };
const type = async (page, loc, text) => { await tap(page, loc); await loc.fill(""); await loc.pressSequentially(text, { delay: 45 }); };
const scroll = async (page, dy, n, ms = 450) => { for (let i = 0; i < n; i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(ms); } };
const choose = async (page, loc, value) => { await loc.scrollIntoViewIfNeeded(); await loc.hover(); await page.waitForTimeout(300); await loc.selectOption(value); };

// 1. Find jobs: Search -> role/location -> Run -> (off camera) -> Matches with fit and reasons -> Past week + Newest -> Save.
if (CLIPS.includes("find-jobs")) {
  const runs = async () => (await api("/api/job-searches")).searches?.find((x) => x.query === ROLE && x.location === PLACE)?.lastRunAt ?? null;
  const before = await runs();
  await record("find-jobs.1", DESKTOP, async (page) => {
    await page.goto(`${BASE}/jobs`);
    await page.getByTestId("job-source-chip").first().waitFor();
    await page.waitForTimeout(900);
    await type(page, page.getByTestId("job-search-query"), ROLE);
    await type(page, page.getByPlaceholder("Bengaluru").first(), PLACE);
    await page.waitForTimeout(500);
    await tap(page, page.getByTestId("job-search-run"));
    await page.getByTestId("job-search-running").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2000);
  });
  // The run is finished once lastRunAt moves and results stop reporting running.
  await until("job search", async () => {
    const id = (await api("/api/job-searches")).searches?.find((x) => x.query === ROLE && x.location === PLACE)?.id;
    return (await runs()) !== before && id && !(await api(`/api/job-searches/${id}/results?status=new`)).running;
  });
  await record("find-jobs.2", DESKTOP, async (page) => {
    await page.goto(`${BASE}/jobs?tab=matches`);
    const pick = page.locator(".js-filters select").first();
    await page.getByTestId("job-match-card").first().waitFor({ timeout: 30_000 });
    if (await pick.count()) { // only there when the user has more than one search
      const label = new RegExp(`^${ROLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\(|$)`, "i");
      const value = await pick.locator("option").filter({ hasText: label }).first().getAttribute("value");
      if (value) await pick.selectOption(value);
    }
    await page.getByTestId("job-match-card").first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.getByTestId("job-match-card").first().locator(".js-reasons").hover();
    await page.waitForTimeout(2000);
    // Filter chips each open one panel; pick an option, then Escape closes it.
    const option = async (chip, text) => {
      await tap(page, page.getByTestId(chip));
      await page.waitForTimeout(500);
      await tap(page, page.locator(".jf-panel:popover-open .jf-opt").filter({ hasText: text }));
      await page.waitForTimeout(1000);
      await page.keyboard.press("Escape");
    };
    await option("job-filter-experience", "Up to 5 years");
    await option("job-filter-fit", `${process.env.MIN_FIT ?? "20"} or more`);
    await option("job-filter-posted", "Past week");
    await page.waitForTimeout(1200);
    await choose(page, page.getByTestId("job-sort"), "newest");
    await page.getByTestId("job-match-card").first().waitFor();
    await page.waitForTimeout(1500);
    await tap(page, page.getByTestId("job-match-save").first());
    await page.waitForTimeout(2200);
  });
}

// 2. Track and apply: tracker columns -> Details and timeline -> Prepare application -> Find openings.
if (CLIPS.includes("track-and-apply")) await record("track-and-apply", DESKTOP, async (page) => {
  await page.goto(`${BASE}/jobs?tab=tracker`);
  const card = page.getByTestId("job-card").filter({ hasText: appCompany });
  await card.waitFor();
  await page.waitForTimeout(1500);
  await tap(page, card.getByTestId("app-details"));
  await page.getByTestId("app-timeline").waitFor();
  await page.waitForTimeout(1000);
  await page.getByTestId("app-timeline").scrollIntoViewIfNeeded();
  await page.getByTestId("app-timeline").hover();
  await page.waitForTimeout(2000);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  await tap(page, card.getByTestId("apply-prepare"));
  await page.getByTestId("apply-ready").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.getByTestId("apply-cover-letter").hover();
  await scroll(page, 300, 6, 650);
  await page.waitForTimeout(800);
  // Find openings runs the in-app search for this role and jumps to Matches; the clip ends while it searches.
  await tap(page, card.getByTestId("job-find-openings"));
  await page.getByTestId("job-search-running").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
});

// 3. Tailor resume: for a saved job -> Tailor -> (off camera) -> before/after score, skills to add, gaps -> save a copy.
if (CLIPS.includes("tailor-resume")) {
  const before = (await api("/api/resume/tailor?latest=1")).job?.id ?? null;
  await record("tailor-resume.1", DESKTOP, async (page) => {
    // The tracker card's "Tailor resume" link (the card may already show "Tailored resume" after Prepare application).
    await page.goto(`${BASE}/resume?app=${APP}&goal=${GOAL}`);
    await page.waitForLoadState("networkidle");
    // The panel reopens on the last result; start a new one from it.
    const again = page.getByRole("button", { name: "Tailor for another job" });
    if (await again.count()) { await page.waitForTimeout(800); await tap(page, again); }
    await page.getByTestId("tailor-start").waitFor();
    await page.waitForTimeout(1000);
    await page.getByTestId("tailor-source").scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await tap(page, page.getByTestId("tailor-start"));
    await page.getByTestId("tailor-running").waitFor();
    await page.waitForTimeout(2500);
  });
  await until("tailoring", async () => { const j = (await api("/api/resume/tailor?latest=1")).job; return j?.id && j.id !== before && j.result; });
  await record("tailor-resume.2", DESKTOP, async (page) => {
    await page.goto(`${BASE}/resume?app=${APP}&goal=${GOAL}`);
    await page.getByTestId("tailor-result").waitFor({ timeout: 30_000 });
    await page.getByTestId("tailor-score").scrollIntoViewIfNeeded();
    await page.getByTestId("tailor-score").hover();
    await page.waitForTimeout(2200);
    await page.getByTestId("tailor-keywords").hover();
    await page.waitForTimeout(1500);
    await scroll(page, 280, 4, 700);
    const safe = page.getByTestId("tailor-accept-safe");
    if (await safe.count()) { await tap(page, safe); await page.waitForTimeout(1500); await page.getByTestId("tailor-score").scrollIntoViewIfNeeded(); await page.waitForTimeout(1800); }
    await tap(page, page.getByTestId("tailor-save"));
    await page.getByTestId("tailor-msg").filter({ hasText: /\S/ }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(2200);
  });
}

// 4. Profiles: hub groups -> LinkedIn step 2 score + fixes -> step 3 Suggest improvements -> (off camera) -> suggestions.
if (CLIPS.includes("profiles")) {
  const before = (await api("/api/platform-profiles/linkedin/rewrite")).id ?? null;
  await record("profiles.1", DESKTOP, async (page) => {
    await page.goto(`${BASE}/profiles`);
    await page.getByTestId("platform-group-core").waitFor();
    await page.waitForTimeout(1500);
    await scroll(page, 300, 3, 600);
    await scroll(page, -300, 3, 250);
    await tap(page, page.getByTestId("platform-linkedin"));
    await page.getByTestId("profile-checks").waitFor();
    await page.waitForTimeout(2000);
    await scroll(page, 280, 5, 700);
    await tap(page, page.getByTestId("profile-next-improve"));
    await tap(page, page.getByTestId("profile-rewrite-start"));
    await page.getByTestId("profile-rewrite-running").waitFor();
    await page.waitForTimeout(2500);
  });
  await until("profile rewrite", async () => { const r = await api("/api/platform-profiles/linkedin/rewrite"); return r.result && r.id !== before; });
  await record("profiles.2", DESKTOP, async (page) => {
    await page.goto(`${BASE}/profiles?p=linkedin`);
    await tap(page, page.getByTestId("profile-step-3"));
    await page.getByTestId("profile-headline-0").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await tap(page, page.getByTestId("profile-headline-1").or(page.getByTestId("profile-headline-0")).first());
    await page.waitForTimeout(1000);
    await page.getByTestId("profile-about").scrollIntoViewIfNeeded();
    await page.getByTestId("profile-about").hover();
    await page.waitForTimeout(2500);
  });
}

// Feed helpers: the card in view, and the Shorts-style Next button.
const current = (page) => page.evaluate(() => { const f = document.querySelector("[data-testid=feed]"); return Math.round(f.scrollTop / f.clientHeight); });
const card = async (page) => page.locator(`[data-testid=feed] [data-idx="${await current(page)}"]`);
const next = async (page) => { await tap(page, page.getByTestId("next-card")); await page.waitForTimeout(1300); };
async function nextUntil(page, kind, max = 25) {
  for (let i = 0; i < max; i++) { if ((await (await card(page)).getAttribute("data-kind")) === kind) return true; await next(page); }
  return false;
}

// 5. Interview prep (mobile): Next to an Answer-first question -> reveal -> Next to a learning card -> mock: answer one -> (off camera) -> rubric.
if (CLIPS.includes("interview-prep")) {
  const session = await record("interview-prep.1", MOBILE, async (page) => {
    await page.goto(`${BASE}/goals/${GOAL}/feed`);
    await page.getByTestId("feed-card").first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    await nextUntil(page, "question", 6);
    await page.waitForTimeout(2500);
    await tap(page, (await card(page)).getByTestId("reveal-outline"));
    await page.waitForTimeout(2500);
    // Next: the learning card that follows the question.
    await next(page);
    const c = await card(page);
    for (let i = 0; i < 2 && await c.getByTestId("next-point-btn").count(); i++) { await tap(page, c.getByTestId("next-point-btn")); await page.waitForTimeout(1400); }
    await page.waitForTimeout(1500);
    await page.goto(`${BASE}/mock?goalId=${GOAL}`);
    await tap(page, page.getByTestId("mock-start"));
    await page.getByTestId("mock-answer").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    await type(page, page.getByTestId("mock-answer"), "At Parcelly I owned the booking API in Go. I profiled a 9 s report query, added a composite index and cut it to 400 ms.");
    await tap(page, page.getByTestId("mock-submit"));
    await page.getByText("Scoring your answer").waitFor();
    await page.waitForTimeout(2000);
    return new URL(page.url()).searchParams.get("session");
  });
  await until("mock score", async () => !!(await api(`/api/mocks/${session}`)).session?.turns?.[0]?.score);
  await record("interview-prep.2", MOBILE, async (page) => {
    await page.goto(`${BASE}/mock?goalId=${GOAL}&session=${session}`);
    const rubric = page.getByTestId("mock-rubric").first();
    await rubric.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    // The 0-5 skill rows and the total, then what worked / what to improve.
    await rubric.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(3000);
    await scroll(page, 200, 2, 1200);
    await page.waitForTimeout(1000);
  });
}

// 6. Board: saved cards -> move one to In progress -> open it -> note (Saved) -> comment.
if (CLIPS.includes("board")) await record("board", DESKTOP, async (page) => {
  await page.goto(`${BASE}/board`);
  const todo = page.getByTestId("nb-col-todo").getByTestId("nb-card");
  await todo.first().waitFor();
  await page.waitForTimeout(1800);
  const c = todo.first();
  const title = (await c.locator(".nb-title").textContent()).trim();
  await choose(page, c.locator("select"), "doing");
  const moved = page.getByTestId("nb-col-doing").getByTestId("nb-card").filter({ hasText: title });
  await moved.waitFor();
  await page.waitForTimeout(1500);
  await tap(page, moved.locator(".nb-title"));
  await page.getByTestId("nb-sheet").waitFor();
  await page.waitForTimeout(1000);
  await type(page, page.getByTestId("nb-note"), "Ask how they shard the ingestion queue. Compare with our Kafka setup.");
  await page.getByTestId("nb-sheet").getByText("Saved", { exact: true }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1200);
  await type(page, page.getByLabel("Add a comment"), "Practise this before Thursday's call");
  await tap(page, page.getByTestId("nb-sheet").getByRole("button", { name: "Add", exact: true }));
  await page.getByTestId("nb-comments").locator("li").first().waitFor();
  await page.waitForTimeout(2200);
});

// 7. Learn feed (mobile): key points, Got it, a quiz, Next/Prev, Deeper -> article slideshow -> Back to the same card.
if (CLIPS.includes("learn-feed")) await record("learn-feed", MOBILE, async (page) => {
  await page.goto(`${BASE}/goals/${LEARN_GOAL}/feed`);
  await page.getByTestId("feed-card").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await nextUntil(page, "concept");
  let c = await card(page);
  const lesson = await c.getAttribute("data-item-id");
  for (let i = 0; i < 3 && await c.getByTestId("next-point-btn").count(); i++) { await tap(page, c.getByTestId("next-point-btn")); await page.waitForTimeout(1300); }
  if (await c.getByTestId("got-it-btn").count()) { await tap(page, c.getByTestId("got-it-btn")); await page.waitForTimeout(1500); }
  if (await nextUntil(page, "quiz", 8)) {
    c = await card(page);
    await page.waitForTimeout(1500);
    await tap(page, c.getByTestId("quiz-choice-1"));
    await c.getByTestId("quiz-result").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(2200);
  }
  // Prev back to the lesson, then Deeper on it.
  for (let i = 0; i < 6 && (await (await card(page)).getAttribute("data-item-id")) !== lesson; i++) { await tap(page, page.getByTestId("prev-card")); await page.waitForTimeout(1100); }
  const at = await current(page);
  await tap(page, (await card(page)).getByTestId("go-deeper-btn"));
  await page.getByTestId("article-title").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.getByTestId("watch-player").scrollIntoViewIfNeeded();
  for (let i = 0; i < 2; i++) { await tap(page, page.getByTestId("slide-next")); await page.waitForTimeout(1800); }
  await scroll(page, 380, 3, 600);
  await scroll(page, -3000, 1);
  await tap(page, page.getByRole("link", { name: "Back to feed" }).first());
  await page.getByTestId("feed-card").first().waitFor();
  await page.waitForTimeout(1500);
  log("  back on card", await current(page), "- left from", at);
  await page.waitForTimeout(1000);
});

// Browse-only tours (nothing is saved). A page guide is a <details> on some pages and a dialog button on others.
const guide = async (page, name) => {
  const g = page.getByTestId(`page-guide-${name}`).first();
  const details = (await g.evaluate((e) => e.tagName)) === "DETAILS";
  await tap(page, details ? g.locator("summary") : g);
  await page.waitForTimeout(2600);
  if (details) await tap(page, g.locator("summary")); else await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
};
// 8. Home: the three ways to start a goal, the page guide, then the dashboard of everything in progress.
if (CLIPS.includes("dashboard")) await record("dashboard", DESKTOP, async (page) => {
  await page.goto(BASE);
  await page.getByTestId("dashboard").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  for (const m of ["mode-job", "mode-prep", "mode-topic"]) { await page.getByTestId(m).hover(); await page.waitForTimeout(700); }
  await guide(page, "home");
  await scroll(page, 420, 4, 900);
  await page.waitForTimeout(1500);
});
// 9. Trends: what the target role asks for, and the gap against the resume.
if (CLIPS.includes("trends")) await record("trends", DESKTOP, async (page) => {
  await page.goto(`${BASE}/trends`);
  await page.getByTestId("trends-sample").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  await scroll(page, 300, 2, 1400);
  await page.getByTestId("trends-gap").scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
});
// 10. Stories: how stories work, the skills they should cover, and the editor (closed without saving).
if (CLIPS.includes("stories")) await record("stories", DESKTOP, async (page) => {
  await page.goto(`${BASE}/stories`);
  await page.getByTestId("story-new").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await guide(page, "stories");
  await tap(page, page.getByTestId("story-new"));
  await page.waitForTimeout(1200);
  await scroll(page, 300, 3, 900);
  await page.waitForTimeout(1500);
});
// 11. Settings: target role and level, the AI engine tip, and a theme switch (back to "Match device" at the end).
if (CLIPS.includes("settings")) await record("settings", DESKTOP, async (page) => {
  await page.goto(`${BASE}/settings`);
  await page.getByTestId("profile-panel").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await scroll(page, 260, 2, 900);
  await page.getByTestId("ai-panel").scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await tap(page, page.getByTestId("tip-settings.aiEngine"));
  await page.waitForTimeout(2200);
  await page.keyboard.press("Escape");
  for (const t of ["graphite", "system"]) {
    await tap(page, page.getByTestId("theme-switcher"));
    await page.waitForTimeout(500);
    await page.getByTestId(`theme-option-${t}`).check({ force: true }); // the swatch sits on top of the radio
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1800);
  }
});

await browser.close();
