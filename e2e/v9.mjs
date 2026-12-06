// Resume import, tailor v2 and error states against the RUNNING app, reusing the careers.mjs session (/tmp/primer8-*).
//   PHASE=errors | PHASE=import | PHASE=tailor node e2e/v9.mjs
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const PHASE = process.env.PHASE ?? "errors";
const ids = JSON.parse(readFileSync("/tmp/primer8-ids.json", "utf8"));
const SIZES = { p: { width: 412, height: 915 }, d: { width: 1280, height: 800 } };
const ok = (c, m) => { if (!c) throw new Error(`FAIL: ${m}`); console.log(`ok  ${m}`); };
const browser = await chromium.launch({ channel: "chrome" });
const page = async (size = "p") => {
  const ctx = await browser.newContext({ viewport: SIZES[size], storageState: "/tmp/primer8-state.json" });
  if (ids.tailorJob) await ctx.addInitScript((j) => sessionStorage.setItem("primer:tailor-job", j), JSON.stringify(ids.tailorJob));
  return ctx.newPage();
};
const shot = (p, n, full = true) => p.screenshot({ path: `/tmp/primer9-${n}.png`, fullPage: full });
const json = (body, status = 200, headers = {}) => ({ status, contentType: "application/json", headers, body: JSON.stringify(body) });

try {
  if (PHASE === "errors") {
    for (const sz of ["p", "d"]) {
      const tag = sz === "p" ? "412" : "1280";
      let p = await page(sz);
      // Route error (root boundary): a malformed goals list makes the home list throw while rendering.
      await p.route("**/api/goals", (r) => r.request().method() === "GET" ? r.fulfill(json({ goals: [{ id: "x", title: "Broken", itemCount: null, lastRunStatus: null }] })) : r.continue());
      await p.goto(BASE);
      await p.getByTestId("error-error").waitFor();
      ok(/Something went wrong/.test(await p.locator("h1").innerText()), `root error.tsx (${tag})`);
      await shot(p, `error-root-${tag}`, false);
      await p.unroute("**/api/goals");
      await p.getByTestId("error-retry").click();
      await p.getByTestId("mode-topic").waitFor();
      ok(true, `Try again (reset) recovers (${tag})`);
      // Segment error: goal page with a goal-less payload.
      await p.route(`**/api/goals/${ids.goalId}`, (r) => r.fulfill(json({ goal: null, runs: [], counts: {} })));
      await p.goto(`${BASE}/goals/${ids.goalId}`);
      await p.getByTestId("error-error").waitFor();
      ok(/This goal did not load/.test(await p.locator("h1").innerText()), `goals/[id]/error.tsx (${tag})`);
      await shot(p, `error-goal-${tag}`, false);
      await p.unroute(`**/api/goals/${ids.goalId}`);
      // Feed segment error.
      await p.route(`**/api/goals/${ids.goalId}/feed*`, (r) => r.fulfill(json({ cards: [{ kind: "item", item: null, score: 0 }] })));
      await p.goto(`${BASE}/goals/${ids.goalId}/feed`);
      await p.getByTestId("error-error").waitFor();
      ok(/The feed stopped/.test(await p.locator("h1").innerText()), `feed/error.tsx (${tag})`);
      await shot(p, `error-feed-${tag}`, false);
      // 403 state.
      await p.route(`**/api/goals/${ids.goalId}`, (r) => r.fulfill(json({ error: "Not yours", code: "forbidden" }, 403)));
      await p.goto(`${BASE}/goals/${ids.goalId}`);
      await p.getByTestId("error-forbidden").waitFor();
      ok(true, `403 state (${tag})`);
      await shot(p, `error-403-${tag}`, false);
      // 429: shared Slow down banner with the retry-after countdown.
      p = await page(sz);
      await p.route("**/api/applications", (r) => r.fulfill(json({ error: "Too many requests.", code: "rate_limited" }, 429, { "retry-after": "42" })));
      await p.goto(`${BASE}/jobs`);
      await p.getByTestId("rate-banner").waitFor();
      ok(/try again in/i.test(await p.getByTestId("rate-banner").innerText()), `429 Slow down banner (${tag})`);
      await shot(p, `error-429-${tag}`, false);
      // Offline banner.
      await p.unroute("**/api/applications");
      await p.goto(`${BASE}/jobs`);
      await p.context().setOffline(true);
      await p.getByTestId("offline-banner").waitFor();
      ok(true, `offline banner (${tag})`);
      await shot(p, `offline-${tag}`, false);
      await p.context().setOffline(false);
      await p.getByTestId("offline-banner").waitFor({ state: "detached" });
      // 404 page.
      await p.goto(`${BASE}/no-such-page`);
      await shot(p, `notfound-${tag}`, false);
    }
  }

  if (PHASE === "import") {
    const txt = "/tmp/primer9-resume.txt";
    writeFileSync(txt, `Asha Rao\nSoftware Engineer | asha@example.com | Pune, India\n\nSUMMARY\nBackend engineer building Node.js APIs and PostgreSQL reporting.\n\nEXPERIENCE\nSoftware Engineer, Acme Payments, Pune — 2021 to Present\n- Built REST APIs in Node.js and Express serving 2 million requests a day\n- Moved reporting queries to PostgreSQL views, cutting report time from 40s to 3s\n\nEDUCATION\nB.E. Computer Engineering, Pune University, 2016 – 2020\n\nSKILLS\nJavaScript, Node.js, PostgreSQL, Git\n`);
    const p = await page("p");
    await p.goto(`${BASE}/resume`);
    await p.locator("summary", { hasText: "Import from a file" }).click();
    await p.getByTestId("resume-upload").setInputFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(6 * 1024 * 1024) });
    ok(/limit is 5 MB/.test(await p.getByTestId("resume-import-status").innerText()), "client-side size check");
    await shot(p, "import-start-412", false);
    await p.getByTestId("resume-upload").setInputFiles(txt);
    const t0 = Date.now();
    for (;;) {
      if (await p.getByTestId("import-review").isVisible()) break;
      const st = await p.getByTestId("resume-import-status").innerText().catch(() => "");
      if (/could not|failed|Use a/i.test(st)) throw new Error(`import failed: ${st}`);
      if (Date.now() - t0 > 200_000) throw new Error("import still parsing after 200 s");
      console.log(`... ${Math.round((Date.now() - t0) / 1000)}s ${st}`);
      await p.waitForTimeout(5000);
    }
    ok(/replaces your current resume/.test(await p.getByTestId("import-review").innerText()), `draft in editor with replace warning (${Math.round((Date.now() - t0) / 1000)} s)`);
    ok((await p.getByTestId("resume-name").inputValue()).includes("Asha"), "draft name filled");
    await shot(p, "import-review-412");
    await p.getByTestId("resume-import-save").click();
    await p.getByTestId("import-review").waitFor({ state: "detached" });
    const saved = await (await p.request.get(`${BASE}/api/resume`)).json();
    ok(saved.resume?.experience?.length >= 1, "imported resume saved");
  }

  if (PHASE === "tailor") {
    for (const sz of ["p", "d"]) {
      const tag = sz === "p" ? "412" : "1280";
      const p = await page(sz);
      await p.goto(`${BASE}/resume?app=${ids.appId}`);
      await p.getByTestId("tailor-result").waitFor({ timeout: 60_000 });
      const kws = await p.getByTestId("tailor-keywords").locator("li").count().catch(() => 0);
      console.log(`info keywords=${kws} groups=${await p.getByTestId("tailor-skill-groups").count()} fills=${await p.locator("[data-testid^=tailor-fill-]").count()} summaryLines=${(await p.getByTestId("tailor-summary-after").innerText().catch(() => "")).split("\n").length}`);
      await shot(p, `tailor-${tag}`);
      if (sz === "d") break;
      const fill = p.locator("[data-testid^=tailor-fill-]").first();
      if (await fill.count()) {
        const i = (await fill.getAttribute("data-testid")).split("-").pop();
        ok(await p.getByTestId(`tailor-accept-${i}`).isDisabled(), "Accept disabled while [add metric] unfilled");
        await fill.fill("20%");
        ok(await p.getByTestId(`tailor-accept-${i}`).isEnabled(), "Accept enabled after filling");
        await p.getByTestId(`tailor-accept-${i}`).click();
      }
      const n = await p.locator("[data-testid^=tailor-accept-]:not([data-testid=tailor-accept-safe]):enabled").count();
      for (let i = 0; i < Math.min(2, n); i++) await p.locator("[data-testid^=tailor-accept-]:not([data-testid=tailor-accept-safe]):enabled").nth(i).click();
      if (await p.getByTestId("tailor-skills").count()) await p.getByTestId("tailor-skills").check();
      await p.getByTestId("tailor-name").fill("Globex v2");
      await p.getByTestId("tailor-save").click();
      await p.getByTestId("tailor-msg").waitFor();
      console.log(`info save: ${await p.getByTestId("tailor-msg").innerText()}`);
      await p.getByTestId("version-open").first().click();
      await p.getByTestId("viewing-version").waitFor();
      await p.emulateMedia({ media: "print" });
      await shot(p, "tailor-print");
      ok(!/\[add metric\]/.test(await p.getByTestId("resume-preview").innerText()), "no [add metric] in the saved version");
    }
  }
  console.log(`PHASE ${PHASE} PASSED`);
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
} finally {
  await browser.close();
}
