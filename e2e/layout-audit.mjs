// Layout audit: visits every page and jobs state at four viewports and fails on overlap, overflow or clipped text.
// Usage: BASE=http://localhost:3000 EMAIL=… PASSWORD=… npm run audit:layout -> /tmp/primer-audit/report.json + screenshots.
// SELFTEST=1 only checks the checks against a fixture with known defects (no app or sign-in needed).
// Optional: PAGES=jobs,login runs only pages whose name starts with one of those; VIEWPORTS=390x844,1280x800.
// Read-only: every non-GET /api call except auth is answered with {} so visiting pages never changes data or starts AI jobs.
import { chromium } from "playwright-core";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const { EMAIL, PASSWORD } = process.env;
const OUT = "/tmp/primer-audit";
const AUTH = `${OUT}/auth.json`;
const VIEWPORTS = (process.env.VIEWPORTS ?? "390x844,768x1024,900x800,1280x800").split(",").map((v) => {
  const [width, height] = v.split("x").map(Number);
  return { width, height };
});
const ONLY = process.env.PAGES?.split(",");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const browser = await chromium.launch({ channel: "chrome" });

// Fixture: one of each defect, plus look-alikes that must pass (ellipsis, line clamp, sr-only, inline text in its ancestor).
if (process.env.SELFTEST) {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await page.setContent(`<body style="margin:0;font:16px sans-serif">
    <div id="wide" style="width:600px">wide</div>
    <p id="under">covered text</p><div style="position:absolute;top:16px;left:0;width:200px;height:40px;background:red"></div>
    <div style="width:60px;height:20px;overflow:hidden;white-space:nowrap" id="clipx">clipped sideways text</div>
    <div style="width:200px;height:20px;overflow:hidden" id="clipy">line one<br>line two</div>
    <div style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">ellipsis is fine here</div>
    <div style="width:200px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1">clamp one<br>clamp two</div>
    <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">sr only</span>
    <p>inline <b>bold</b> text</p>
    <button id="zero" style="width:0;height:0;padding:0;border:0"></button>
    <button id="hid" style="position:relative">hidden btn</button><div style="position:relative;margin-top:-30px;height:40px;background:blue"></div>
    <div style="height:900px"></div><div style="position:fixed;bottom:0;left:0;right:0;height:30px;background:#000"></div><p id="end">end of page</p>
  </body>`);
  const got = (await page.evaluate(audit)).map((f) => `${f.check}:${f.el ?? ""}`).sort();
  const want = ["clipped:div#clipx", "clipped:div#clipy", "covered-control:button#hid", "covered-text:p#end", "covered-text:p#under", "overflow:", "zero-size:button#zero"];
  await browser.close();
  if (JSON.stringify(got) !== JSON.stringify(want)) { console.error("SELFTEST failed\n got:", got, "\nwant:", want); process.exit(1); }
  console.log("SELFTEST ok:", got.length, "known defects found, no false positives");
  process.exit(0);
}
if (!EMAIL || !PASSWORD) throw new Error("Set EMAIL and PASSWORD.");

// Sign in through /login, as e2e/record-howto.mjs does, and reuse the session for every page.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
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

// Dynamic ids: the first goal, the first item with a ready article (else the first item), the first search with matches.
const apiCtx = await browser.newContext({ storageState: AUTH });
const api = async (path) => {
  const r = await apiCtx.request.get(BASE + path);
  return r.ok() ? r.json() : null;
};
const goals = (await api("/api/goals"))?.goals ?? [];
const goal = goals[0]?.id;
let item;
for (const g of goals) {
  // Read articles belong to seen items, so look at the review feed (seen) as well as the normal one.
  const cardsOf = async (q) => ((await api(`/api/goals/${g.id}/feed${q}`))?.cards ?? []).filter((c) => c.kind === "item").map((c) => c.item.id);
  const ids = [...new Set([...(await cardsOf("")), ...(await cardsOf("?review=1"))])];
  item ??= ids[0];
  let ready;
  for (const id of ids) if ((await api(`/api/items/${id}/deepdive`))?.status === "ready") { ready = id; break; }
  if (ready) { item = ready; break; }
}
let search;
for (const s of (await api("/api/job-searches"))?.searches ?? []) {
  if ((await api(`/api/job-searches/${s.id}/results?status=new`))?.total > 0) { search = s.id; break; }
}
await apiCtx.close();
log("goal", goal, "item", item, "search", search);

const wide = (vp) => vp.width >= 900;
const matches = `/jobs?tab=matches${search ? `&search=${search}` : ""}`;
const cards = (page) => page.getByTestId("job-match-card").first().waitFor({ timeout: 20_000 });
const openChip = (chip) => async (page) => {
  await cards(page);
  await page.getByTestId(chip).click();
  await page.locator(".jf-panel:popover-open").waitFor();
};
// name, path, signed in, optional setup (returns false to skip this viewport).
const PAGES = [
  ["login", "/login", false],
  ["signup", "/signup", false],
  ["learn", "/", true],
  ...(goal ? [
    ["goal", `/goals/${goal}`, true],
    ["feed", `/goals/${goal}/feed`, true],
    ["questions", `/goals/${goal}/questions`, true],
    ["test", `/goals/${goal}/test`, true],
  ] : []),
  ...(item ? [["article", `/learn/${item}`, true]] : []),
  ["board", "/board", true],
  ["resume", "/resume", true],
  ["profiles", "/profiles", true],
  ["jobs-search", "/jobs", true],
  ["jobs-matches", matches, true, cards],
  ["jobs-filter-panel", matches, true, (page, vp) => wide(vp) && openChip("job-filter-fit")(page)],
  ["jobs-salary-panel", matches, true, (page, vp) => wide(vp) && openChip("job-filter-salary")(page)],
  ["jobs-filter-sheet", matches, true, async (page, vp) => {
    if (wide(vp)) return false;
    await cards(page);
    await page.getByTestId("job-filters-open").click();
    await page.getByTestId("job-filters-sheet").waitFor();
  }],
  ["jobs-tracker", "/jobs?tab=tracker", true],
  ["trends", "/trends", true],
  ["stories", "/stories", true],
  ["mock", "/mock", true],
  ["settings", "/settings", true],
].filter(([name]) => !ONLY || ONLY.some((p) => name.startsWith(p)));

// Runs in the page. Scrolls the document in viewport steps and returns every failure found.
function audit() {
  const W = innerWidth, H = innerHeight;
  const failures = [];
  const css = (el) => getComputedStyle(el);
  const sel = (el) => {
    const parts = [];
    for (let e = el, i = 0; e && e.nodeType === 1 && i < 3; e = e.parentElement, i++) {
      const tid = e.getAttribute("data-testid");
      const cls = [...e.classList].slice(0, 2).map((c) => `.${c}`).join("");
      parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : "") + (tid ? `[data-testid=${tid}]` : "") + cls);
      if (e.id || tid) break;
    }
    return parts.join(" > ");
  };
  const snippet = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const devtools = (el) => !!el.closest?.("nextjs-portal");
  // Hidden on purpose: screen-reader-only text, clip / clip-path, or not rendered.
  const hidden = (el) => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
    for (let e = el; e; e = e.parentElement) {
      if (e.classList.contains("sr-only")) return true;
      const s = css(e);
      if (s.clip !== "auto" && s.position === "absolute" || s.clipPath !== "none") return true;
    }
    return false;
  };
  // The part of the element's box not clipped away by scrolling or overflow-hidden ancestors, in viewport coordinates.
  const visibleBox = (el, r = el.getBoundingClientRect()) => {
    let [l, t, rt, b] = [r.left, r.top, r.right, r.bottom];
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const s = css(e);
      if (s.position === "fixed") break;
      if (s.overflowX !== "visible" || s.overflowY !== "visible") {
        const c = e.getBoundingClientRect();
        if (s.overflowX !== "visible") { l = Math.max(l, c.left + e.clientLeft); rt = Math.min(rt, c.left + e.clientLeft + e.clientWidth); }
        if (s.overflowY !== "visible") { t = Math.max(t, c.top + e.clientTop); b = Math.min(b, c.top + e.clientTop + e.clientHeight); }
      }
    }
    l = Math.max(l, 0); t = Math.max(t, 0); rt = Math.min(rt, W); b = Math.min(b, H);
    return rt - l >= 2 && b - t >= 2 ? { l, t, r: rt, b } : null;
  };
  // What is painted on top at a point, ignoring the Next.js dev-tools badge.
  const hitAt = (x, y) => document.elementsFromPoint(x, y).find((e) => !devtools(e));
  const ok = (el, hit) => hit && (hit === el || el.contains(hit) || hit.contains(el));

  // Top layer: while a popover or modal dialog is open, only its own content is checked.
  const layer = [...document.querySelectorAll(":popover-open, dialog[open]")].filter((e) => !devtools(e));
  const scope = (el) => !layer.length || layer.some((p) => p.contains(el));

  // 1. Horizontal overflow of the document, with the elements sticking out past the right edge.
  const doc = document.documentElement;
  if (doc.scrollWidth > W) {
    const culprits = [...document.body.querySelectorAll("*")]
      .filter((e) => !devtools(e) && e.getBoundingClientRect().right > W + 1 && !hidden(e))
      .filter((e) => !e.parentElement || e.parentElement.getBoundingClientRect().right <= W + 1)
      .slice(0, 5).map(sel);
    failures.push({ check: "overflow", detail: `document scrollWidth ${doc.scrollWidth} > viewport ${W}`, culprits });
  }

  // Elements with their own text, and interactive controls.
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
  const all = [...document.body.querySelectorAll("*")].filter((e) => !devtools(e) && !["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION"].includes(e.tagName));
  const texts = all.filter((e) => own(e).length);
  const controls = all.filter((e) => e.matches("a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex='-1'])"));

  // 2. Clipped text: text laid out outside a box that hides overflow, unless an ellipsis or line clamp says so on purpose.
  for (const el of texts) {
    if (hidden(el) || !scope(el)) continue;
    for (const node of own(el)) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      for (let e = el; e && e !== document.body; e = e.parentElement) {
        const s = css(e);
        const hx = s.overflowX === "hidden" || s.overflowX === "clip", hy = s.overflowY === "hidden" || s.overflowY === "clip";
        if (!hx && !hy) { if (s.position === "fixed") break; continue; }
        const intentional = (prop) => { for (let a = el; a; a = a === e ? null : a.parentElement) if (prop(css(a))) return true; return false; };
        const c = e.getBoundingClientRect();
        const box = { l: c.left + e.clientLeft, t: c.top + e.clientTop, r: c.left + e.clientLeft + e.clientWidth, b: c.top + e.clientTop + e.clientHeight };
        const outX = hx && rects.some((r) => r.left < box.l - 1 || r.right > box.r + 1) && !intentional((x) => x.textOverflow === "ellipsis");
        const outY = hy && rects.some((r) => r.top < box.t - 1 || r.bottom > box.b + 1) && !intentional((x) => x.webkitLineClamp !== "none" && x.webkitLineClamp !== "");
        if (outX || outY) {
          failures.push({ check: "clipped", axis: outX ? "x" : "y", el: sel(el), by: sel(e), text: node.textContent.trim().slice(0, 60) });
          break;
        }
        if (s.position === "fixed") break;
      }
    }
  }

  // 3. Zero-size controls.
  for (const el of controls) {
    if (hidden(el) || !scope(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) failures.push({ check: "zero-size", el: sel(el), text: snippet(el) });
  }

  // 4. Covered text and controls, checked in viewport steps. A target fails only if it is never seen uncovered,
  //    so content passing under a sticky header while scrolling is fine, but anything a bar covers for good is not.
  const targets = new Map(); // el -> { kind, seen, by }
  for (const el of texts) if (!hidden(el) && scope(el)) targets.set(el, { kind: "text", seen: false, by: null });
  for (const el of controls) if (!hidden(el) && scope(el)) targets.set(el, { kind: "control", seen: false, by: null });
  const points = (el, t) => {
    if (t.kind === "control") {
      const v = visibleBox(el);
      return v ? [[(v.l + v.r) / 2, (v.t + v.b) / 2]] : [];
    }
    // Centre of each own text node's first line, if that point is not clipped by a scroller.
    return own(el).map((n) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = [...range.getClientRects()].find((x) => x.width > 0);
      if (!r) return null;
      const v = visibleBox(el, r);
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return v && x >= v.l && x < v.r && y >= v.t && y < v.b ? [x, y] : null;
    }).filter(Boolean);
  };
  const max = Math.max(0, doc.scrollHeight - H);
  const steps = [];
  for (let y = 0; y < max; y += Math.floor(H * 0.8)) steps.push(y);
  steps.push(max);
  for (const y of steps) {
    scrollTo({ top: y, behavior: "instant" });
    for (const [el, t] of targets) {
      if (t.seen) continue;
      for (const [x, py] of points(el, t)) {
        const hit = hitAt(x, py);
        if (ok(el, hit)) { t.seen = true; break; }
        t.by ??= hit ? sel(hit) : "nothing";
      }
    }
  }
  scrollTo({ top: 0, behavior: "instant" });
  for (const [el, t] of targets) {
    if (!t.seen && t.by) failures.push({ check: `covered-${t.kind}`, el: sel(el), text: snippet(el), by: t.by });
  }
  return failures;
}

const report = { base: BASE, ids: { goal, item, search }, viewports: VIEWPORTS, pages: [], failures: 0 };
for (const [name, path, signedIn, setup] of PAGES) {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: vp, reducedMotion: "reduce", ...(signedIn && { storageState: AUTH }) });
    await ctx.route(`${BASE}/api/**`, (r) => {
      const req = r.request();
      return req.method() === "GET" || req.url().includes("/api/auth/") ? r.continue() : r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    const page = await ctx.newPage();
    const tag = `${name}@${vp.width}x${vp.height}`;
    try {
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      if (setup && (await setup(page, vp)) === false) { await ctx.close(); continue; }
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      const failures = await page.evaluate(audit);
      // A screenshot failure is not a layout failure; note it and keep the audit result.
      // Open popover or dialog: the viewport is what matters. Otherwise the page, capped at 6 screens (Matches lists hundreds of cards).
      const [open, height] = await page.evaluate(() => [!!document.querySelector(":popover-open, dialog[open]"), document.documentElement.scrollHeight]);
      const frame = open ? {} : { fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: Math.min(height, vp.height * 6) } };
      const shot = await page.screenshot({ path: `${OUT}/${name}-${vp.width}x${vp.height}.png`, ...frame, timeout: 15_000 }).then(() => "", (e) => String(e.message).split("\n")[0]);
      if (shot) log("     screenshot skipped:", shot);
      report.pages.push({ name, path, viewport: vp, failures });
      report.failures += failures.length;
      log(failures.length ? "FAIL" : "ok  ", tag, failures.length || "");
      for (const f of failures) log("     ", JSON.stringify(f));
    } catch (e) {
      report.pages.push({ name, path, viewport: vp, failures: [{ check: "error", detail: String(e.message ?? e).split("\n")[0] }] });
      report.failures++;
      log("ERR ", tag, String(e.message ?? e).split("\n")[0]);
    }
    await ctx.close().catch(() => {});
  }
}
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
log(`${report.pages.length} page views, ${report.failures} failures -> ${OUT}/report.json`);
process.exit(report.failures ? 1 : 0);
