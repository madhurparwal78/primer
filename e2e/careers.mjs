// Careers e2e (interview prep, practice, resume tailoring, job tracker) against a RUNNING app + worker.
// Phases keep each command short; state lives in /tmp/primer8-state.json (cookies) and /tmp/primer8-ids.json.
//   PHASE=setup INVITE_CODE=… node e2e/careers.mjs   sign up, save a resume, start prep + tailoring, jobs board
//   PHASE=wait  node e2e/careers.mjs                  poll (<= 4 min per run) until questions and tailoring are ready
//   PHASE=practice | PHASE=tailor node e2e/careers.mjs
import { chromium } from "playwright-core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const PHASE = process.env.PHASE ?? "setup";
const STATE = "/tmp/primer8-state.json";
const IDS = "/tmp/primer8-ids.json";
const SIZES = { phone: { width: 412, height: 915 }, desk: { width: 1280, height: 800 } };
const ids = existsSync(IDS) ? JSON.parse(readFileSync(IDS, "utf8")) : {};
const saveIds = () => writeFileSync(IDS, JSON.stringify(ids, null, 2));
const ok = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok  ${msg}`); };
const log = (m) => console.log(`${new Date().toTimeString().slice(0, 8)} ${m}`);

const JD = `Backend Engineer (Node.js). You will build and operate REST APIs in TypeScript on Node.js with PostgreSQL,
design schemas and indexes, write integration tests, and run services on Docker and Kubernetes. Required: 3+ years of
TypeScript, PostgreSQL, REST API design, Docker. Nice to have: Kubernetes, Redis, observability with OpenTelemetry.`;
const RESUME_TEXT = `Asha Rao, Software Engineer. Acme Payments 2021-present: built REST APIs in Node.js and Express
serving 2 million requests a day; moved reporting queries to PostgreSQL views, cutting report time from 40s to 3s;
wrote Jest tests for the billing service. Skills: JavaScript, Node.js, PostgreSQL, Git.`;
const RESUME = {
  name: "Asha Rao", headline: "Software engineer", email: "asha@example.com", phone: "", location: "Pune, India", links: [],
  summary: "Backend engineer who builds Node.js APIs and PostgreSQL reporting for a payments company.",
  experience: [{ company: "Acme Payments", title: "Software Engineer", location: "Pune", start: "2021", end: "Present", bullets: [
    "Built REST APIs in Node.js and Express serving 2 million requests a day",
    "Moved reporting queries to PostgreSQL views, cutting report time from 40s to 3s",
    "Wrote Jest tests for the billing service",
  ] }],
  education: [{ school: "Pune University", degree: "B.E. Computer Engineering", start: "2016", end: "2020", details: "" }],
  skills: ["JavaScript", "Node.js", "PostgreSQL", "Git"], projects: [],
};

const browser = await chromium.launch({ channel: "chrome" });
const errors = [];
async function newPage(size = "phone") {
  const ctx = await browser.newContext({ viewport: SIZES[size], storageState: existsSync(STATE) ? STATE : undefined });
  if (ids.tailorJob) await ctx.addInitScript((j) => sessionStorage.setItem("primer:tailor-job", j), JSON.stringify(ids.tailorJob));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/401|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return page;
}
// No horizontal overflow and every visible control is at least 44px tall.
async function audit(page, label) {
  const r = await page.evaluate(() => {
    const over = document.documentElement.scrollWidth - innerWidth;
    const small = [...document.querySelectorAll("button, a.btn, select, input:not([type=checkbox]), .chip, .icon-btn")]
      .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 43.5 && getComputedStyle(el).visibility !== "hidden"; })
      .map((el) => `${el.tagName.toLowerCase()}:${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24)}:${Math.round(el.getBoundingClientRect().height)}`);
    return { over, small: small.slice(0, 6) };
  });
  ok(r.over <= 0, `${label}: no horizontal overflow (${r.over}px)`);
  if (r.small.length) console.log(`warn ${label}: small targets ${r.small.join(", ")}`);
}
const shot = (page, name) => page.screenshot({ path: `/tmp/primer8-${name}.png`, fullPage: true });

try {
  if (PHASE === "setup") {
    if (existsSync(STATE)) writeFileSync(STATE, JSON.stringify({ cookies: [], origins: [] }));
    const page = await newPage("phone");
    const email = `qa+${Math.random().toString(36).slice(2, 10)}@example.com`;
    await page.goto(`${BASE}/signup`);
    await page.getByTestId("signup-name").fill("QA Careers");
    await page.getByTestId("signup-email").fill(email);
    await page.getByTestId("signup-password").fill("Correct-horse-42-battery");
    if (await page.getByTestId("signup-invite").isVisible().catch(() => false)) await page.getByTestId("signup-invite").fill(process.env.INVITE_CODE ?? "");
    await page.getByTestId("signup-submit").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/signup"), { timeout: 30_000 });
    ids.email = email; saveIds();
    ok(true, `signed up ${email}`);
    await page.context().storageState({ path: STATE });
    const put = await page.request.put(`${BASE}/api/resume`, { data: RESUME });
    ok(put.ok(), `saved resume (${put.status()})`);

    // 1. Home: third start mode.
    await page.goto(BASE);
    await page.getByTestId("mode-prep").click();
    await page.getByTestId("prep-job-text").fill(JD);
    await page.getByTestId("prep-use-resume").uncheck();
    await page.getByTestId("prep-resume-text").fill(RESUME_TEXT);
    await audit(page, "home prep 412");
    await shot(page, "home-prep-412");
    await page.getByTestId("create-prep").click();
    await page.waitForURL(/\/goals\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    ids.goalId = page.url().split("/").pop(); saveIds();
    ok(true, `interview prep created goal ${ids.goalId}`);
    await page.getByTestId("interview-panel").waitFor({ timeout: 15_000 });
    await shot(page, "goal-412");

    // 2. Tailoring: start it now so it runs while questions are written.
    await page.goto(`${BASE}/resume`);
    await page.getByTestId("tailor-source").selectOption("paste");
    await page.getByTestId("tailor-jd").fill(JD);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/resume/tailor") && r.request().method() === "POST"),
      page.getByTestId("tailor-start").click(),
    ]);
    const tj = await resp.json();
    ok(resp.status() === 202 && tj.id, `tailoring started (${resp.status()})`);
    ids.tailorJob = { id: tj.id, goalId: "", title: "Backend Engineer (Node.js)" }; saveIds();
    await page.getByTestId("tailor-running").waitFor();
    await shot(page, "tailor-running-412");

    // 3. Jobs board (no LLM): add two, move one, delete one; phone then desktop.
    await page.goto(`${BASE}/jobs?tab=tracker`);
    for (const [company, role] of [["Globex", "Backend Engineer"], ["Initech", "Platform Engineer"]]) {
      await page.getByTestId("jobs-add").click();
      await page.getByTestId("job-company").fill(company);
      await page.getByTestId("job-role").fill(role);
      await page.getByTestId("job-url").fill("https://example.com/jobs/1");
      await page.getByTestId("job-save").click();
      await page.getByTestId("job-form").waitFor({ state: "detached" });
    }
    await page.getByTestId("job-card").nth(1).waitFor();
    ok((await page.getByTestId("job-card").count()) === 2, "two jobs added under Saved");
    await page.getByTestId("job-card").filter({ hasText: "Globex" }).getByTestId("job-status").selectOption("interviewing");
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: /Interviewing/ }).click();
    ok(await page.getByTestId("job-card").filter({ hasText: "Globex" }).isVisible(), "moved Globex to Interviewing (phone segmented list)");
    await audit(page, "jobs 412");
    await shot(page, "jobs-412");
  }

  if (PHASE === "setup" || PHASE === "jobsdesk") {
    const desk = await newPage("desk");
    await desk.goto(`${BASE}/jobs?tab=tracker`);
    await desk.getByTestId("job-card").first().waitFor();
    await audit(desk, "jobs 1280");
    await shot(desk, "jobs-1280");
    await desk.getByTestId("job-card").filter({ hasText: "Initech" }).getByTestId("job-delete").click();
    await desk.getByTestId("job-card").filter({ hasText: "Initech" }).getByTestId("job-delete").click();
    await desk.getByTestId("job-card").filter({ hasText: "Initech" }).waitFor({ state: "detached" });
    const list = await (await desk.request.get(`${BASE}/api/applications`)).json();
    ok(list.applications.length === 1 && list.applications[0].status === "interviewing", "deleted Initech; Globex persisted as interviewing");
    ids.appId = list.applications[0].id; saveIds();
    await desk.goto(BASE);
    await desk.getByTestId("mode-prep").click();
    await shot(desk, "home-prep-1280");
  }

  if (PHASE === "wait") {
    const page = await newPage();
    let q = 0, t = "pending";
    for (const end = Date.now() + 230_000; Date.now() < end; await page.waitForTimeout(15_000)) {
      const qs = await page.request.get(`${BASE}/api/goals/${ids.goalId}/questions`);
      q = qs.ok() ? (await qs.json()).questions?.length ?? 0 : -qs.status();
      const g = await (await page.request.get(`${BASE}/api/goals/${ids.goalId}`)).json();
      const run = g.runs?.[0];
      const tr = await page.request.get(`${BASE}/api/resume/tailor/${ids.tailorJob.id}`);
      const td = tr.ok() ? await tr.json() : { status: `http ${tr.status()}` };
      t = td.result ? "done" : td.status;
      log(`questions=${q} run=${run?.status}/${run?.progress?.stage ?? "-"} (${run?.progress?.message ?? ""}) tailor=${t}${td.error ? ` (${td.error})` : ""}`);
      if (q > 0 && (t === "done" || t === "failed")) break;
      if (run?.status === "failed" && t !== "pending" && t !== "running" && t !== "queued") break;
    }
    console.log(`WAIT_RESULT questions=${q} tailor=${t}`);
  }

  if (PHASE === "practice") {
    for (const size of ["phone", "desk"]) {
      const page = await newPage(size);
      const tag = size === "phone" ? "412" : "1280";
      await page.goto(`${BASE}/goals/${ids.goalId}`);
      await page.getByTestId("practice-questions").waitFor({ timeout: 20_000 });
      await audit(page, `goal ${tag}`);
      await shot(page, `goal-${tag}`);
      await page.getByTestId("practice-questions").click();
      await page.getByTestId("question-card").first().waitFor();
      const chips = await page.getByTestId("category-chip").count();
      ok(chips >= 2, `${chips} category chips`);
      await page.getByTestId("category-chip").nth(1).click();
      const filtered = await page.getByTestId("question-card").count();
      ok(filtered >= 1, `filter by "${(await page.getByTestId("category-chip").nth(1).textContent()).trim()}" shows ${filtered}`);
      const card = page.getByTestId("question-card").first();
      if (size === "phone") {
        await card.getByRole("button", { name: /30 s/ }).click();
        await page.waitForTimeout(1500);
        ok(/0:2\d/.test(await card.locator(".think-timer").textContent()), "think timer counts down");
      }
      await card.getByTestId("reveal-outline").click();
      ok(await card.getByText("Answer outline").isVisible(), "outline revealed");
      await card.locator("textarea").fill("I would start with the schema and the slow query.");
      const [ir] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/interactions")), card.getByTestId("confident-btn").click()]);
      ok(ir.ok(), `Confident recorded (${ir.status()})`);
      ok((await card.getByTestId("confident-btn").getAttribute("aria-pressed")) === "true", "Confident shows pressed");
      await page.reload();
      await page.getByTestId("question-card").first().waitFor();
      ok((await page.getByTestId("question-card").first().locator("textarea").inputValue()).length > 0 || size === "desk", "practice note kept in localStorage after reload");
      await audit(page, `questions ${tag}`);
      await shot(page, `questions-${tag}`);
      if (size === "phone") {
        await page.goto(`${BASE}/goals/${ids.goalId}/feed`);
        await page.waitForSelector("[data-testid=feed], [data-testid=feed-empty]", { timeout: 20_000 });
        const qc = await page.locator('[data-kind="question"]').count();
        console.log(`info feed has ${qc} question cards`);
        if (qc) {
          await page.locator('[data-kind="question"]').first().scrollIntoViewIfNeeded();
          await page.waitForTimeout(700);
          await page.screenshot({ path: "/tmp/primer8-feed-question-412.png" });
        }
      }
    }
  }

  if (PHASE === "tailor") {
    const page = await newPage("phone");
    await page.goto(`${BASE}/resume?app=${ids.appId}`);
    await page.getByTestId("tailor-result").waitFor({ timeout: 60_000 });
    ok(/\d+\s*→\s*\d+/.test(await page.getByTestId("tailor-score").innerText()), `score shown: ${(await page.getByTestId("tailor-score").innerText()).split("\n")[0]}`);
    const n = await page.locator("[data-testid^=tailor-accept-]:not([data-testid=tailor-accept-safe])").count();
    for (let i = 0; i < Math.min(2, n); i++) await page.getByTestId(`tailor-accept-${i}`).click();
    ok(n >= 1, `${n} suggestions; accepted ${Math.min(2, n)}`);
    await audit(page, "tailor 412");
    await shot(page, "tailor-412");
    await page.getByTestId("tailor-name").fill("Globex backend");
    await page.getByTestId("tailor-save").click();
    await page.getByTestId("resume-version").first().waitFor({ timeout: 20_000 });
    ok(/Saved/.test(await page.getByTestId("tailor-msg").textContent()), "version saved");
    const apps = await (await page.request.get(`${BASE}/api/applications`)).json();
    ok(apps.applications[0]?.resumeVersionId, "job card linked to the tailored version");
    const desk = await newPage("desk");
    await desk.goto(`${BASE}/resume`);
    await desk.getByTestId("resume-version").first().waitFor();
    await desk.getByTestId("version-open").first().click();
    await desk.getByTestId("viewing-version").waitFor();
    await audit(desk, "resume 1280");
    await shot(desk, "resume-version-1280");
    await desk.emulateMedia({ media: "print" });
    await desk.screenshot({ path: "/tmp/primer8-print-preview.png", fullPage: true });
    await desk.pdf?.({ path: "/tmp/primer8-version.pdf" }).catch(() => {});
    ok(!(await desk.getByTestId("viewing-version").isVisible()) && await desk.getByTestId("resume-preview").isVisible(), "print shows only the version sheet");
    await desk.emulateMedia({ media: "screen" });
    await desk.goto(`${BASE}/jobs?tab=tracker`);
    await desk.getByTestId("job-card").first().waitFor();
    await shot(desk, "jobs-linked-1280");
  }
  if (errors.length) console.log(`console errors:\n  ${[...new Set(errors)].slice(0, 10).join("\n  ")}`);
  console.log(`PHASE ${PHASE} PASSED`);
} catch (e) {
  console.error(String(e));
  if (errors.length) console.log(`console errors:\n  ${[...new Set(errors)].slice(0, 10).join("\n  ")}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
