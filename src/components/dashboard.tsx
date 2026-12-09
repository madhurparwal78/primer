"use client";

// The signed-in home ('Today'): one card per part of the loop (learn, practice, test, resume, find, apply, track).
// GET /api/dashboard is owned by another module, so every field is coerced before rendering.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, CalendarClock, ChevronRight, ClipboardCheck, FileText, IdCard, MessagesSquare, Search } from "lucide-react";
import { ProgressRing } from "@/components/progress-ring";
import { STATUSES } from "@/components/careers";
import { clean } from "@/components/text";
import { plural } from "@/components/format";
import { mockHref } from "@/components/mock-interview";
import { ProfileSetup, useProfile } from "@/components/career-profile";
import { BlueprintCard } from "@/components/blueprint";
import { RoadmapCard } from "@/components/roadmap";
import { TrendsCard } from "@/components/trends";
import { usePlatformScores, usePlatforms } from "@/components/platform-profiles";

const SKIP_KEY = "primer:profile-skip";

// Profile setup until one exists (unless skipped this browser), then the interview loop it implies.
type Profile = ReturnType<typeof useProfile>;
function CareerStart({ goalId, p: [profile, setProfile], skipped, setSkipped }: { goalId?: string; p: Profile; skipped: boolean; setSkipped: (v: boolean) => void }) {
  if (profile === undefined) return null;
  if (profile) return <BlueprintCard key={JSON.stringify(profile)} profile={profile} goalId={goalId} wide />;
  if (skipped) return null;
  return <ProfileSetup onSaved={setProfile} onSkip={() => setSkipped(true)} />;
}

const s = (x: unknown) => (typeof x === "string" ? x : "");
const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, x) : 0);
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const list = (x: unknown) => (Array.isArray(x) ? x.map(obj) : []);
/** Scores may arrive as 0-1 or 0-100; always show 0-100. */
export const pct = (x: unknown) => { const v = n(x); return Math.round(Math.min(100, v <= 1 ? v * 100 : v)); };

export function when(iso: string, time = false) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleString(undefined, time ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
}

interface Dash {
  learning: { goalId: string; title: string; mastery: number; dueReviews: number; nextTopic: string; ready: boolean }[];
  interview: { goalId: string; title: string; questions: number; confident: number; practiceAgain: number }[];
  applications: { byStatus: Record<string, number>; followUpsDue: { applicationId: string; company: string; role: string; appliedAt: string }[]; upcomingInterviews: { applicationId: string; company: string; role: string; at: string }[] };
  jobs: { searches: number; newMatches: number; topMatches: { listingId: string; title: string; company: string; score: number }[] };
  resume: { hasResume: boolean; bullets: { strong: number; good: number; weak: number } };
  tests: { latest: { id: string; goalId: string; title: string; score: number; submittedAt: string }[] };
  prep: { stories: number; gaps: string[]; mocks: number; lastScore: number | null; trend: "up" | "down" | "flat" | null; unfinishedMock: boolean };
  unfinishedTest: { goalId: string; id: string } | null;
}

// Stories + mocks summary; the API shape is new, so accept a few spellings and render nothing that is missing.
function readPrep(o: Record<string, unknown>): Dash["prep"] {
  const ip = obj(o.interviewPrep), st = obj(o.stories ?? ip.stories), m = obj(o.mocks ?? ip.mocks);
  const gaps = (Array.isArray(st.gaps) ? st.gaps : Array.isArray(st.competencyGaps) ? st.competencyGaps : [])
    .map((g) => clean(s(g) || s(obj(g).label) || s(obj(g).competency)).replace(/_/g, " ")).filter(Boolean);
  const totals = Array.isArray(m.trend) ? m.trend.filter((x): x is number => typeof x === "number") : Array.isArray(m.recent) ? m.recent.map((x) => n(obj(x).total ?? x)) : [];
  const raw = m.lastTotal ?? m.lastScore ?? totals.at(-1);
  const delta = typeof m.trend === "number" ? m.trend : typeof m.change === "number" ? m.change : totals.length >= 2 ? totals.at(-1)! - totals.at(-2)! : null;
  const trend = m.trend === "up" || m.trend === "down" || m.trend === "flat" ? m.trend : delta === null ? null : delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  const mocks = n(m.count ?? m.total), lastScore = typeof raw === "number" ? Math.round(raw) : null;
  // Older APIs have no unfinished flag; any mock without a scored one means it is unfinished.
  const unfinishedMock = m.unfinished === true || n(m.unfinished) > 0 || n(m.inProgress) > 0 || (mocks > 0 && lastScore === null);
  return { stories: n(st.count ?? st.total), gaps, mocks, lastScore, trend, unfinishedMock };
}

function readDash(v: unknown): Dash {
  const o = obj(v), a = obj(o.applications), j = obj(o.jobs), r = obj(o.resume), b = obj(r.bullets);
  const byStatus: Record<string, number> = {};
  for (const [k, x] of Object.entries(obj(a.byStatus))) byStatus[k] = n(x);
  return {
    learning: list(o.learning).filter((g) => s(g.goalId)).map((g) => ({ goalId: s(g.goalId), title: s(g.title), mastery: Math.min(1, n(g.mastery) > 1 ? n(g.mastery) / 100 : n(g.mastery)), dueReviews: n(g.dueReviews), nextTopic: s(g.nextTopic), ready: g.ready !== false })),
    interview: list(o.interview).filter((g) => s(g.goalId)).map((g) => ({ goalId: s(g.goalId), title: s(g.title), questions: n(g.questions), confident: n(g.confident), practiceAgain: n(g.practiceAgain) })),
    applications: {
      byStatus,
      followUpsDue: list(a.followUpsDue).filter((x) => s(x.applicationId)).map((x) => ({ applicationId: s(x.applicationId), company: s(x.company), role: s(x.role), appliedAt: s(x.appliedAt) })),
      upcomingInterviews: list(a.upcomingInterviews).filter((x) => s(x.applicationId) && s(x.at)).map((x) => ({ applicationId: s(x.applicationId), company: s(x.company), role: s(x.role), at: s(x.at) })),
    },
    jobs: { searches: n(j.searches), newMatches: n(j.newMatches), topMatches: list(j.topMatches).filter((x) => s(x.title)).slice(0, 3).map((x) => ({ listingId: s(x.listingId), title: s(x.title), company: s(x.company), score: pct(x.score) })) },
    resume: { hasResume: r.hasResume === true, bullets: { strong: n(b.strong), good: n(b.good), weak: n(b.weak) } },
    prep: readPrep(o),
    unfinishedTest: [obj(o.tests).unfinished, obj(o.tests).inProgress].flatMap((x) => (Array.isArray(x) ? x.map(obj) : x ? [obj(x)] : []))
      .filter((x) => s(x.goalId)).map((x) => ({ goalId: s(x.goalId), id: s(x.id) }))[0] ?? null,
    tests: { latest: list(obj(o.tests).latest).filter((x) => s(x.id)).slice(0, 3).map((x) => ({ id: s(x.id), goalId: s(x.goalId), title: s(x.title), score: pct(x.score), submittedAt: s(x.submittedAt) })) },
  };
}

function Card({ id, icon, title, children, action }: { id: string; icon: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="dash-card" data-testid={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="dash-card-h">{icon}{title}</h2>
      <div className="dash-card-body">{children}</div>
      {action && <div className="dash-card-foot">{action}</div>}
    </section>
  );
}
const Go = ({ href, children, testId, primary }: { href: string; children: React.ReactNode; testId?: string; primary?: boolean }) =>
  <Link className={primary ? "btn primary" : "btn"} href={href} data-testid={testId}>{children} <ChevronRight size={16} aria-hidden="true" /></Link>;

type Action = { key: string; title: string; why: string; href: string; cta: string };
/** One next step, highest priority first. Pure, so the order is easy to check. */
/** The user's main platforms, in the API's ranking. */
type Scores = { platform: string; name: string; has: boolean; score: number | null }[] | null;
export function nextAction(d: Dash, needsProfile: boolean, profiles: Scores = null): Action {
  const a = d.applications;
  if (needsProfile) return { key: "profile", title: "Finish your career profile", why: "Your role and level decide which questions, tests and openings Primer shows you.", href: "#pf-h", cta: "Finish profile" };
  if (!d.resume.hasResume) return { key: "resume", title: "Add your resume", why: "Tailoring, job scores and questions about your past all start from it.", href: "/resume", cta: "Add your resume" };
  const first = profiles?.[0];
  if (first && !profiles.some((p) => p.has)) return { key: "profiles", title: `Check your ${first.name} profile`, why: "Recruiters search profiles before they open a resume. See what they find and what is missing.", href: `/profiles?p=${encodeURIComponent(first.platform)}`, cta: "Check profile" };
  const low = profiles?.find((p) => p.score !== null && p.score < 50);
  if (low) return { key: "profiles", title: `Fix your ${low.name} profile`, why: `It scores ${low.score} / 100. The checks list what to fix first.`, href: `/profiles?p=${encodeURIComponent(low.platform)}`, cta: "See fixes" };
  if (d.prep.unfinishedMock) return { key: "mock", title: "Finish your mock interview", why: "You have a mock in progress. Finish it to get a score.", href: "/mock", cta: "Finish mock" };
  if (d.unfinishedTest) return { key: "test", title: "Finish your test", why: "You started a test and have not submitted it.", href: `/goals/${d.unfinishedTest.goalId}/test${d.unfinishedTest.id ? `?attempt=${d.unfinishedTest.id}` : ""}`, cta: "Finish test" };
  const next = a.upcomingInterviews[0];
  const weak = [...d.interview].sort((x, y) => y.practiceAgain - x.practiceAgain)[0];
  if (next && weak) return { key: "practice", title: `Practice before ${next.company || "your interview"}`, why: `Interview ${when(next.at, true)}. ${weak.practiceAgain ? `${plural(weak.practiceAgain, "question")} marked to practice again.` : "Run through your questions once more."}`, href: `/goals/${weak.goalId}/questions`, cta: "Practice now" };
  const due = a.followUpsDue[0];
  if (due) return { key: "followup", title: `Follow up with ${due.company || "the employer"}`, why: `A short note keeps you on their list. ${due.role || "Your application"}${due.appliedAt ? `, applied ${when(due.appliedAt)}` : ""}`, href: `/jobs?app=${due.applicationId}`, cta: "Follow up" };
  if (d.jobs.newMatches > 0) return { key: "matches", title: `Review ${plural(d.jobs.newMatches, "new match", "new matches")}`, why: "Each one is scored against your resume.", href: "/jobs?tab=matches", cta: "Review matches" };
  const g = d.learning.find((x) => x.ready);
  if (g) return { key: "learn", title: `Continue ${clean(g.title)}`, why: g.nextTopic ? `Next: ${clean(g.nextTopic)}` : g.dueReviews ? `${plural(g.dueReviews, "review")} due` : "Pick up where you left off.", href: `/goals/${g.goalId}/feed`, cta: "Continue" };
  return { key: "search", title: "Set up a job search", why: "Search many job boards at once and see how each posting fits.", href: "/jobs?tab=search", cta: "Set up a search" };
}

function NextAction({ act }: { act: Action }) {
  return (
    <section className="dash-card dash-wide next-action" data-testid="next-action" data-key={act.key} aria-labelledby="na-h">
      <p className="next-action-k">Next best action</p>
      <h2 id="na-h" className="next-action-h">{act.title}</h2>
      <p className="meta">{act.why}</p>
      {act.href.startsWith("#")
        ? <a className="btn primary" href={act.href} data-testid="next-action-go">{act.cta} <ChevronRight size={16} aria-hidden="true" /></a>
        : <Go href={act.href} testId="next-action-go" primary>{act.cta}</Go>}
    </section>
  );
}

export function Dashboard() {
  const prof = useProfile();
  const { list: ranked } = usePlatforms();
  // Core platforms for the user's role; with no career profile everything ranks core, so the top three.
  const main = Array.isArray(ranked) ? (prof[0] ? ranked.filter((p) => p.relevance === "core") : ranked.slice(0, 3)) : ranked === "error" ? [] : null;
  const raw = usePlatformScores(main && prof[0] !== undefined ? main.map((p) => p.id) : null);
  const scores: Scores = raw && main && raw.map((x) => ({ ...x, name: main.find((p) => p.id === x.platform)?.name ?? x.platform }));
  const [skipped, setSkipped] = useState(false);
  useEffect(() => { try { setSkipped(localStorage.getItem(SKIP_KEY) === "1"); } catch { /* private mode */ } }, []);
  const skip = (v: boolean) => { setSkipped(v); try { localStorage.setItem(SKIP_KEY, "1"); } catch { /* private mode */ } };
  const [d, setD] = useState<Dash | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    fetch("/api/dashboard").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((x) => setD(readDash(x))).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  if (failed) return (
    <div className="error-box" role="alert" data-testid="dashboard"><p>Could not load today&apos;s overview.</p><button className="btn" onClick={load}>Retry</button></div>
  );
  if (!d) return <div className="dash-grid" data-testid="dashboard" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton dash-skel" />)}</div>;

  const a = d.applications;
  const total = Object.values(a.byStatus).reduce((x, y) => x + y, 0);
  const firstGoal = d.learning[0]?.goalId ?? d.interview[0]?.goalId;
  const { strong, good, weak } = d.resume.bullets;
  const bullets = strong + good + weak;

  return (
    <div className="dash-grid" data-testid="dashboard">
      {prof[0] !== undefined && scores !== null && <NextAction act={nextAction(d, !prof[0] && !skipped, scores)} />}
      <CareerStart goalId={d.interview[0]?.goalId} p={prof} skipped={skipped} setSkipped={skip} />
      {prof[0] && <RoadmapCard goalId={d.interview[0]?.goalId} wide />}
      {prof[0] && <TrendsCard />}
      <Card id="dash-learning" icon={<BookOpen size={18} aria-hidden="true" />} title="Continue learning">
        {d.learning.length ? (
          <ul className="dash-list">
            {d.learning.slice(0, 3).map((g) => (
              <li key={g.goalId} className="dash-goal">
                <ProgressRing value={g.mastery} size={52} label={`${clean(g.title)} mastery`} />
                <Link href={`/goals/${g.goalId}`} className="dash-goal-text">
                  <span className="dash-goal-title">{clean(g.title)}</span>
                  <span className="meta">
                    {g.dueReviews > 0 ? `${plural(g.dueReviews, "review")} due` : "No reviews due"}
                    {g.nextTopic ? ` · Next: ${clean(g.nextTopic)}` : ""}
                  </span>
                </Link>
                {g.ready
                  ? <Link className="btn primary" href={`/goals/${g.goalId}/feed`} aria-label={`Continue ${clean(g.title)}`}>Continue</Link>
                  : <span className="meta">Preparing</span>}
              </li>
            ))}
          </ul>
        ) : <p className="muted">Nothing in progress. Name a topic above to start.</p>}
      </Card>

      <Card id="dash-interview" icon={<MessagesSquare size={18} aria-hidden="true" />} title="Interview prep">
        {d.interview.length ? (
          <ul className="dash-list">
            {d.interview.slice(0, 3).map((g) => (
              <li key={g.goalId} className="dash-row">
                <div className="dash-goal-text">
                  <span className="dash-goal-title">{clean(g.title)}</span>
                  <span className="meta">{plural(g.questions, "question")} · {g.confident} confident · {g.practiceAgain} to practice again</span>
                </div>
                <Link className="btn" href={`/goals/${g.goalId}/questions`} aria-label={`Practice ${clean(g.title)}`}>Practice</Link>
                <Link className="btn ghost" href={mockHref({ goalId: g.goalId })} aria-label={`Mock interview for ${clean(g.title)}`}>Mock</Link>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No interview prep yet. Choose &lsquo;Prepare for an interview&rsquo; above and paste a job posting.</p>}
        <div className="dash-prep" data-testid="dash-prep">
          <Link href="/stories" className="dash-prep-item">
            <span className="dash-prep-n">{d.prep.stories}</span>
            <span className="dash-prep-text"><strong>{d.prep.stories === 1 ? "Story" : "Stories"}</strong>
              <span className="meta">{d.prep.gaps.length ? `Gaps: ${d.prep.gaps.slice(0, 3).join(", ")}${d.prep.gaps.length > 3 ? ` +${d.prep.gaps.length - 3} more` : ""}` : d.prep.stories ? "No competency gaps" : "Write your first story"}</span></span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
          <Link href="/mock" className="dash-prep-item">
            <span className="dash-prep-n">{d.prep.mocks}</span>
            <span className="dash-prep-text"><strong>{d.prep.mocks === 1 ? "Mock" : "Mocks"}</strong>
              <span className="meta">{d.prep.lastScore !== null ? `Last ${d.prep.lastScore} / 100${d.prep.trend ? ` · ${d.prep.trend === "up" ? "trending up" : d.prep.trend === "down" ? "trending down" : "steady"}` : ""}` : d.prep.unfinishedMock ? "Finish your mock to get a score" : "No scored mocks yet"}</span></span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </Card>

      <Card id="dash-tests" icon={<ClipboardCheck size={18} aria-hidden="true" />} title="Tests"
        action={firstGoal ? <Go href={`/goals/${d.tests.latest[0]?.goalId || firstGoal}/test`}>Take a test</Go> : undefined}>
        {d.tests.latest.length ? (
          <ul className="dash-list">
            {d.tests.latest.map((t) => (
              <li key={t.id} className="dash-row">
                <Link className="dash-goal-text" href={`/goals/${t.goalId}/test?attempt=${t.id}`}>
                  <span className="dash-goal-title">{clean(t.title)}</span>
                  <span className="meta">{when(t.submittedAt)}</span>
                </Link>
                <span className="dash-score">{t.score}%</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">{firstGoal ? "No tests yet. A timed test shows which topics need another pass." : "Tests open once you have a goal with cards."}</p>}
      </Card>

      <Card id="dash-applications" icon={<CalendarClock size={18} aria-hidden="true" />} title="Applications"
        action={<Go href="/jobs?tab=tracker">Open tracker</Go>}>
        {total > 0 ? (
          <>
            <ol className="pipeline" aria-label="Applications by status">
              {STATUSES.map((st) => (
                <li key={st.value} data-zero={!a.byStatus[st.value] || undefined}><strong>{a.byStatus[st.value] ?? 0}</strong><span>{st.label}</span></li>
              ))}
            </ol>
            {a.upcomingInterviews.length > 0 && (
              <>
                <h3 className="dash-sub">Upcoming interviews</h3>
                <ul className="dash-list">
                  {a.upcomingInterviews.slice(0, 3).map((x) => (
                    <li key={x.applicationId} className="dash-row">
                      <Link className="dash-goal-text" href={`/jobs?app=${x.applicationId}`}>
                        <span className="dash-goal-title">{x.role} at {x.company}</span>
                        <span className="meta">{when(x.at, true)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {a.followUpsDue.length > 0 && (
              <>
                <h3 className="dash-sub">Follow-ups due</h3>
                <ul className="dash-list">
                  {a.followUpsDue.slice(0, 3).map((x) => (
                    <li key={x.applicationId} className="dash-row">
                      <div className="dash-goal-text">
                        <span className="dash-goal-title">{x.role} at {x.company}</span>
                        {x.appliedAt && <span className="meta">Applied {when(x.appliedAt)}</span>}
                      </div>
                      <Link className="btn" href={`/jobs?app=${x.applicationId}`} aria-label={`Follow up: ${x.role} at ${x.company}`}>Follow up</Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        ) : <p className="muted">No applications tracked yet. Save a job from your matches, or add one in the tracker.</p>}
      </Card>

      <Card id="dash-jobs" icon={<Search size={18} aria-hidden="true" />} title="Job matches"
        action={d.jobs.searches > 0 ? <Go href="/jobs?tab=matches">View matches</Go> : <Go href="/jobs?tab=search" primary>Set up a job search</Go>}>
        {d.jobs.searches > 0 ? (
          <>
            <p className="dash-big"><strong>{d.jobs.newMatches}</strong> new {d.jobs.newMatches === 1 ? "match" : "matches"}</p>
            {d.jobs.topMatches.length > 0 && (
              <ul className="dash-list">
                {d.jobs.topMatches.map((m) => (
                  <li key={m.listingId || m.title} className="dash-row">
                    <div className="dash-goal-text"><span className="dash-goal-title">{m.title}</span><span className="meta">{m.company}</span></div>
                    <span className="dash-score" aria-label={`Recruiter search match ${m.score} of 100`}>{m.score}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : <p className="muted">Search many job boards at once. Each posting is scored against your resume.</p>}
      </Card>

      <Card id="dash-resume" icon={<FileText size={18} aria-hidden="true" />} title="Resume"
        action={<Go href="/resume" primary={!d.resume.hasResume}>{d.resume.hasResume ? "Improve" : "Upload your resume"}</Go>}>
        {d.resume.hasResume ? (bullets > 0 ? (
          <>
            <div className="strength" aria-hidden="true">
              {strong > 0 && <i data-k="strong" style={{ flexGrow: strong }} />}
              {good > 0 && <i data-k="good" style={{ flexGrow: good }} />}
              {weak > 0 && <i data-k="weak" style={{ flexGrow: weak }} />}
            </div>
            <p className="meta">{strong} strong · {good} good · {weak} weak {weak === 1 ? "bullet" : "bullets"}</p>
          </>
        ) : <p className="muted">Your resume has no bullets yet. Add your experience so it can be scored.</p>)
          : <p className="muted">Upload a resume to tailor it to each job and build interview questions from your own experience.</p>}
      </Card>

      <Card id="dash-profiles" icon={<IdCard size={18} aria-hidden="true" />} title="Profiles"
        action={<Go href="/profiles">{scores?.some((p) => p.has) ? "Improve profiles" : "Check your profiles"}</Go>}>
        {scores === null ? <div className="skeleton" style={{ height: 44 }} aria-busy="true" /> : !scores.length ? <p className="muted">Could not load your platforms. Open Profiles to try again.</p> : (
          <ul className="dash-list" data-testid="dash-profile-scores">
            {scores.map((x) => (
              <li key={x.platform} className="dash-row">
                <Link className="dash-goal-text" href={`/profiles?p=${encodeURIComponent(x.platform)}`}>
                  <span className="dash-goal-title">{x.name}</span>
                  <span className="meta">{x.has ? (x.score === null ? "Saved, checks not run" : "Profile score") : "Not added yet"}</span>
                </Link>
                {x.has && x.score !== null && <span className="dash-score" aria-label={`${x.name} profile score ${x.score} of 100`}>{x.score}</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>

    </div>
  );
}
