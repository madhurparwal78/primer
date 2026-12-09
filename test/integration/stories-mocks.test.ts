import { config } from "@/lib/config";
import { execSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PgBoss } from "pg-boss";
import { q, pool } from "@/lib/db";
import { getAuth } from "@/lib/auth";
import { saveResume } from "@/lib/resume";
import { saveProfile } from "@/lib/profile";
import { wipeUser } from "@/lib/storage";
import { stopBoss } from "@/lib/research/enqueue";
import { storyDraftJob } from "@/lib/stories";
import { scoreJob } from "@/lib/mock";
import { briefJob } from "@/lib/brief";
import { GET as storiesGet, POST as storiesPost } from "@/app/api/stories/route";
import { PATCH as storyPatch, DELETE as storyDelete } from "@/app/api/stories/[id]/route";
import { GET as coverageGet } from "@/app/api/stories/coverage/route";
import { POST as draftPost } from "@/app/api/stories/draft-from-resume/route";
import { GET as draftGet } from "@/app/api/stories/draft-from-resume/[id]/route";
import { GET as mocksGet, POST as mocksPost } from "@/app/api/mocks/route";
import { GET as mockGet } from "@/app/api/mocks/[id]/route";
import { POST as answerPost } from "@/app/api/mocks/[id]/answer/route";
import { POST as finishPost } from "@/app/api/mocks/[id]/finish/route";
import { GET as briefGet, POST as briefPost } from "@/app/api/applications/[id]/brief/route";
import { GET as dashboardGet } from "@/app/api/dashboard/route";
import { RESUME } from "../unit/resume.test";
import type { CompanyBrief, Dashboard, MockSession, Story, StoryDraft } from "@/lib/types";

vi.spyOn(PgBoss.prototype, "send").mockResolvedValue("job");
vi.mock("@/lib/connectors/wikipedia", () => ({
  fetchWikipedia: async () => [{ type: "article", url: "https://en.wikipedia.org/wiki/Acme_Corp", title: "Acme Corp", source: "wikipedia",
    text: "Acme Corp is a maker of rocket skates and anvils. It sells to coyotes worldwide." }],
}));
vi.mock("@/lib/connectors/hn", () => ({
  fetchHn: async () => [
    { type: "news", url: "https://news.example/acme-api", title: "Acme launches Roadrunner API", source: "hn", publishedAt: "2026-11-30T10:00:00Z",
      text: "Acme launches Roadrunner API. Acme opened its API to developers." },
    { type: "news", url: "https://news.example/other", title: "Unrelated story", source: "hn", text: "Nothing here", publishedAt: null },
    { type: "news", url: "https://techcrunch.example/acme-2016", title: "Acme raises seed round", source: "hn", publishedAt: "2016-03-01T10:00:00Z", text: "Acme raises seed round." },
    { type: "news", url: "https://news.example/acme-vs-globex", title: "Acme vs Globex: why we switched", source: "hn", publishedAt: "2026-10-01T10:00:00Z", text: "Acme vs Globex compared." },
  ],
}));

const TAG = "zb2";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (cookie: string, url = "http://localhost:3000/x") => new Request(url, { headers: { cookie } });
const send = (cookie: string, body: unknown, method = "POST") =>
  new Request("http://localhost:3000/x", { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({ body: { name: "x", email, password: "correct horse battery" }, returnHeaders: true });
  return { cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id: response.user.id };
}
const lastJob = async (table: string) => (await q<{ id: string }>(`SELECT id FROM ${table} ORDER BY created_at DESC LIMIT 1`))[0].id;

let A: { cookie: string; id: string };
let B: { cookie: string; id: string };
let goal = "";
let app = "";
let bApp = "";

beforeAll(async () => {
  execSync("npx tsx scripts/migrate.ts", { stdio: "inherit" });
  A = await signUp(`a-${TAG}@example.com`);
  B = await signUp(`b-${TAG}@example.com`);
  await saveResume(A.id, RESUME);
  [{ id: goal }] = await q<{ id: string }>(`INSERT INTO goals (user_id, title, kind) VALUES ($1, 'Interview prep: Backend', 'interview') RETURNING id`, [A.id]);
  for (const [i, [category, question]] of [["behavioral", "Tell me about running Kafka at Acme."], ["technical", "Explain Kafka partitions."]].entries()) {
    await q(`INSERT INTO interview_questions (user_id, goal_id, ord, category, topic, question) VALUES ($1, $2, $3, $4, 'Behavioral', $5)`, [A.id, goal, i, category, question]);
  }
  [{ id: app }] = await q<{ id: string }>(`INSERT INTO applications (user_id, company, role, goal_id, job_text) VALUES ($1, 'Acme', 'Backend Engineer', $2, 'Python and Kafka engineer') RETURNING id`, [A.id, goal]);
  [{ id: bApp }] = await q<{ id: string }>(`INSERT INTO applications (user_id, company, role) VALUES ($1, 'Initech', 'Engineer') RETURNING id`, [B.id]);
});
afterAll(async () => {
  for (const u of [A, B]) {
    await q(`DELETE FROM stories WHERE user_id = $1`, [u.id]);
    await q(`DELETE FROM mock_sessions WHERE user_id = $1`, [u.id]);
    await wipeUser(u.id);
    await q(`DELETE FROM "user" WHERE id = $1`, [u.id]);
  }
  await stopBoss();
  await pool.end();
});

describe("story bank", () => {
  let story: Story;
  it("CRUD, coverage, and B can't see or touch A's stories", async () => {
    const res = await storiesPost(send(A.cookie, { title: "Kafka outage", action: "Ran Kafka", competencies: ["ownership", "failure"] }));
    expect(res.status).toBe(201);
    story = (await res.json()).story;
    expect(story).toMatchObject({ title: "Kafka outage", situation: "", source: "user", metrics: [] });
    expect((await storiesPost(send(A.cookie, { title: "x", competencies: ["heroism"] }))).status).toBe(400);
    const patched = await storyPatch(send(A.cookie, { result: "Fewer pages", metrics: ["2 incidents"] }, "PATCH"), ctx(story.id));
    expect((await patched.json()).story).toMatchObject({ title: "Kafka outage", result: "Fewer pages", metrics: ["2 incidents"] });
    const cov = await (await coverageGet(get(A.cookie))).json();
    expect(cov.competencies).toContainEqual({ name: "ownership", count: 1 });
    expect(cov.gaps).toContain("conflict");

    expect((await (await storiesGet(get(B.cookie))).json()).stories).toEqual([]);
    expect((await storyPatch(send(B.cookie, { title: "pwned" }, "PATCH"), ctx(story.id))).status).toBe(404);
    expect((await storyDelete(get(B.cookie), ctx(story.id))).status).toBe(404);
    expect((await (await storiesGet(get(A.cookie))).json()).stories).toHaveLength(1);
  });
  it("drafts from the resume: grounded, not saved, private", async () => {
    expect((await draftPost(send(B.cookie, {}))).status).toBe(404); // B has no resume
    const res = await draftPost(send(A.cookie, {}));
    expect(res.status).toBe(202);
    const { id } = await res.json();
    expect((await (await draftGet(get(A.cookie), ctx(id))).json()).status).toBe("queued");
    await storyDraftJob.process(id);
    const body = await (await draftGet(get(A.cookie), ctx(id))).json() as { status: string; drafts: StoryDraft[] };
    expect(body.status).toBe("ready");
    expect(body.drafts.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(body.drafts)).not.toMatch(/Google|300|heroism/);
    expect(body.drafts.every((d) => d.source === "resume_draft" && !d.competencies.includes("heroism" as never))).toBe(true);
    expect(body.drafts.every((d) => d.situation.includes("[what made this hard?]"))).toBe(true); // no tension in the resume: ask, don't invent
    expect((await draftGet(get(B.cookie), ctx(id))).status).toBe(404);
    expect((await (await storiesGet(get(A.cookie))).json()).stories).toHaveLength(1); // drafts not auto-saved
  });
  it("unresolved prompts block saving; a draft keeps them and survives a reload", async () => {
    const holey = { title: "Churn model", action: "I chose XGBoost. [what did you decide and why?]", competencies: ["customer focus", "customer", "teamwork"] };
    const refused = await storiesPost(send(A.cookie, holey));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "unresolved_placeholders", fields: ["action"] });
    const res = await storiesPost(send(A.cookie, { ...holey, draft: true }));
    expect(res.status).toBe(201);
    const draft = (await res.json()).story as Story;
    expect(draft).toMatchObject({ draft: true, competencies: ["customer", "collaboration"] });
    const reloaded = (await (await storiesGet(get(A.cookie))).json()).stories as Story[];
    expect(reloaded.find((s) => s.id === draft.id)?.action).toContain("[what did you decide and why?]");
    expect((await storyPatch(send(A.cookie, { draft: false }, "PATCH"), ctx(draft.id))).status).toBe(400); // still has a hole
    const done = await storyPatch(send(A.cookie, { action: "I chose XGBoost because it handled missing values .", draft: false }, "PATCH"), ctx(draft.id));
    expect((await done.json()).story).toMatchObject({ draft: false, action: "I chose XGBoost because it handled missing values." });
    await storyDelete(get(A.cookie), ctx(draft.id));
  });
});

describe("mock interviews", () => {
  let s: MockSession;
  const answer = (cookie: string, id: string, body: unknown) => answerPost(send(cookie, body), ctx(id));
  const session = async (id: string) => (await (await mockGet(get(A.cookie), ctx(id))).json()).session as MockSession;

  it("creates from the application's goal questions, then least-covered competencies; private", async () => {
    const res = await mocksPost(send(A.cookie, { roundType: "behavioral", applicationId: app, questions: 3 }));
    expect(res.status).toBe(201);
    s = (await res.json()).session;
    expect(s).toMatchObject({ goalId: goal, applicationId: app, status: "active", overall: null });
    expect(s.turns.map((t) => t.question)[0]).toBe("Tell me about running Kafka at Acme.");
    expect(s.turns).toHaveLength(3);
    expect(s.turns[1].question).toMatch(/led a group/i); // ownership is covered by A's story
    expect((await mocksPost(send(B.cookie, { roundType: "behavioral", goalId: goal }))).status).toBe(400);
    expect((await mocksPost(send(B.cookie, { roundType: "behavioral", applicationId: app }))).status).toBe(400);
    expect((await mocksPost(send(A.cookie, { roundType: "behavioral", questions: 9 }))).status).toBe(400);
    expect((await mockGet(get(B.cookie), ctx(s.id))).status).toBe(404);
    expect((await answer(B.cookie, s.id, { turn: 0, answer: "hi" })).status).toBe(404);
  });
  it("scores an answer against the rubric, asks one follow-up, grounds the better answer, feeds mastery", async () => {
    const long = "At Acme I ran Kafka for the team. The situation was frequent outages, my task was to stabilise it, and the result was fewer pages.";
    expect((await answer(A.cookie, s.id, { turn: 0, answer: long })).status).toBe(202);
    expect((await answer(A.cookie, s.id, { turn: 0, answer: long })).status).toBe(409); // still scoring
    expect((await answer(A.cookie, s.id, { turn: 0, answer: "x", isFollowUp: true })).status).toBe(409); // no follow-up yet
    await scoreJob.process(await lastJob("mock_scorings"));
    let t = (await session(s.id)).turns[0];
    expect(t).toMatchObject({ answer: long, scoring: false, followUp: "What was the measurable result of your work?" });
    expect(t.score).toMatchObject({ structure: 4, metrics: 3, relevance: 5, total: 75, dimensions: ["structure", "specifics", "metrics", "relevance", "communication"] });
    expect(t.score!.betterAnswer).not.toMatch(/Netflix|40/);
    const [m] = await q<{ kind: string }>(`SELECT kind FROM interactions WHERE user_id = $1 AND goal_id = $2 AND question_id IS NOT NULL`, [A.id, goal]);
    expect(m.kind).toBe("confident");

    expect((await answer(A.cookie, s.id, { turn: 0, answer: "Short.", isFollowUp: true })).status).toBe(202);
    await scoreJob.process(await lastJob("mock_scorings"));
    t = (await session(s.id)).turns[0];
    expect(t.followUpScore?.total).toBe(25);
    expect(t.followUp).toBe("What was the measurable result of your work?"); // follow-ups don't chain
    expect((await answer(A.cookie, s.id, { turn: 0, answer: "again" })).status).toBe(409);
    expect((await answer(A.cookie, s.id, { turn: 7, answer: "x" })).status).toBe(400);
  });
  it("finish aggregates scored answers (no LLM) and shows in history", async () => {
    const res = await finishPost(get(A.cookie), ctx(s.id));
    const done = (await res.json()).session as MockSession;
    expect(done.status).toBe("done");
    expect(done.overall).toMatchObject({ total: 50, structure: 3, betterAnswer: "" });
    expect(done.overall!.improve[0]).toBe("Add a measurable result");
    expect(done.dimensions).toHaveLength(5);
    expect((await answer(A.cookie, s.id, { turn: 1, answer: "late" })).status).toBe(409);
    // History includes the session just finished, with its total.
    const hist = (await (await mocksGet(get(A.cookie, `http://localhost:3000/api/mocks?goalId=${goal}`))).json()).mocks;
    expect(hist).toEqual([{ id: s.id, roundType: "behavioral", status: "done", total: 50, createdAt: s.createdAt }]);
    expect((await (await mocksGet(get(A.cookie))).json()).mocks.map((m: { id: string }) => m.id)).toContain(s.id);
    expect((await (await mocksGet(get(B.cookie))).json()).mocks).toEqual([]);
    expect((await finishPost(get(B.cookie), ctx(s.id))).status).toBe(404);
  });
  it("system design: real prompts, its own rubric, off-topic answers capped at 40; technical: concept questions per topic", async () => {
    await saveProfile(A.id, { roleFamily: "software", roleTitle: "Backend Engineer", level: "senior", region: "global", yearsExperience: 6, targetCompanies: [] });
    const res = await mocksPost(send(A.cookie, { roundType: "system_design", questions: 2 }));
    expect(res.status).toBe(201);
    const sd = (await res.json()).session as MockSession;
    expect(sd.turns.map((t) => t.question)).toEqual(["Design a URL shortener like bit.ly.", "Design a rate limiter for a public API."]);
    expect(sd.dimensions).toEqual(["requirements", "high-level design", "data & storage", "scale & trade-offs", "communication"]);
    expect((await mocksPost(send(A.cookie, { roundType: "technical", questions: 2 }))).status).toBe(400);

    const strong = "Requirements first: shortener handles 100M URLs, reads dominate. API: POST /shorten returns a code. Store code to URL in a key-value table, cache hot codes, partition by code hash.";
    expect((await answer(A.cookie, sd.id, { turn: 0, answer: strong })).status).toBe(202);
    await scoreJob.process(await lastJob("mock_scorings"));
    const good = (await session(sd.id)).turns[0].score!;
    expect(good.total).toBe(75);
    const offTopic = "Object oriented programming has four pillars: encapsulation, inheritance, polymorphism and abstraction, with classes.";
    expect((await answer(A.cookie, sd.id, { turn: 1, answer: offTopic })).status).toBe(202);
    await scoreJob.process(await lastJob("mock_scorings"));
    const off = (await session(sd.id)).turns[1].score!;
    expect(off.total).toBeLessThanOrEqual(40);
    expect(off.offTopic).toBe(true);

    const tech = (await (await mocksPost(send(A.cookie, { roundType: "technical", questions: 4 }))).json()).session as MockSession;
    expect(tech.turns[0].question).toBe("How does a hash map work internally, and what happens on a collision?"); // senior coding topic
    expect(tech.turns.every((t) => !/Walk me through/.test(t.question))).toBe(true);
    const fromGoal = (await (await mocksPost(send(A.cookie, { roundType: "technical", goalId: goal, questions: 3 }))).json()).session as MockSession;
    expect(fromGoal.turns[0].question).toBe("Explain Kafka partitions.");
  });
  it("dashboard reflects stories and mocks", async () => {
    const d = await (await dashboardGet(get(A.cookie))).json() as Dashboard;
    expect(d.stories.count).toBe(1);
    expect(d.stories.gaps).toContain("conflict");
    expect(d.stories.gaps).not.toContain("ownership");
    expect(d.mocks).toMatchObject({ lastTotal: 50, trend: [50], change: null });
    expect(d.mocks.count).toBeGreaterThanOrEqual(4);
  });
  it("caps scored answers per day", async () => {
    const res = await mocksPost(send(B.cookie, { roundType: "sales" }));
    const bs = (await res.json()).session as MockSession;
    expect(bs.turns).toHaveLength(5);
    expect((await finishPost(get(B.cookie), ctx(bs.id))).status).toBe(422);
    await q(`INSERT INTO mock_scorings (user_id, session_id, turn, status) SELECT $1, $2, 0, 'ready' FROM generate_series(1, $3)`, [B.id, bs.id, config.MOCK_DAILY_CAP]);
    expect((await answer(B.cookie, bs.id, { turn: 0, answer: "Sell me this pen." })).status).toBe(429);
    const [{ turns }] = await q<{ turns: MockSession["turns"] }>(`SELECT turns FROM mock_sessions WHERE id = $1`, [bs.id]);
    expect(turns[0]).toMatchObject({ answer: null, scoring: false }); // rolled back
  });
});

describe("company brief", () => {
  it("grounded in cited public sources and the resume; private; capped", async () => {
    expect((await briefPost(send(B.cookie, {}), ctx(app))).status).toBe(404);
    expect((await (await briefGet(get(A.cookie), ctx(app))).json()).status).toBe("none");
    const res = await briefPost(send(A.cookie, {}), ctx(app));
    expect(res.status).toBe(202);
    await briefJob.process(await lastJob("company_briefs"));
    const body = await (await briefGet(get(A.cookie), ctx(app))).json() as { status: string; result: CompanyBrief };
    expect(body.status).toBe("ready");
    const r = body.result;
    expect(r.company.summary).toContain("rocket skates");
    expect(JSON.stringify(r)).not.toMatch(/Mars|1802|Quantum|Uncited|loved by everyone|Netflix|Zorblax/);
    expect(r.company.products).toEqual(["Acme Corp"]);
    expect(r.company.recentNews).toEqual([{ title: "Acme launches Roadrunner API", url: "https://news.example/acme-api", date: "2026-11-30" }]);
    expect(r.company.sources.map((x) => x.url)).toContain("https://en.wikipedia.org/wiki/Acme_Corp");
    expect(JSON.stringify(r)).not.toMatch(/acme-2016|acme-vs-globex|Globex/); // old and comparison items never used
    expect(r.company.notice ?? null).toBeNull(); // two usable sources: not thin
    expect(r.tellMeAboutYourself).toMatch(/backend engineer/i);
    expect(r.questionsToAsk.length).toBeGreaterThanOrEqual(4);
    expect((await briefGet(get(B.cookie), ctx(app))).status).toBe(404);

    await q(`INSERT INTO company_briefs (user_id, application_id, resume, status) SELECT $1, $2, '{}', 'ready' FROM generate_series(1, $3)`, [B.id, bApp, config.BRIEF_DAILY_CAP]);
    await saveResume(B.id, RESUME);
    expect((await briefPost(send(B.cookie, {}), ctx(bApp))).status).toBe(429);
  });
});
