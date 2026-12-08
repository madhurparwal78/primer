"use client";

// The signed-in home ('Today'): one card per part of the loop (learn, practice, test, resume, find, apply, track).
// GET /api/dashboard is owned by another module, so every field is coerced before rendering.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, CalendarClock, ChevronRight, ClipboardCheck, FileText, MessagesSquare, Search } from "lucide-react";
import { ProgressRing } from "@/components/progress-ring";
import { STATUSES } from "@/components/careers";
import { clean } from "@/components/text";
import { plural } from "@/components/format";
import { mockHref } from "@/components/mock-interview";
import { ProfileSetup, useProfile } from "@/components/career-profile";
import { BlueprintCard } from "@/components/blueprint";

const SKIP_KEY = "primer:profile-skip";

// Profile setup until one exists (unless skipped this browser), then the interview loop it implies.
function CareerStart({ goalId }: { goalId?: string }) {
  const [profile, setProfile] = useProfile();
  const [skipped, setSkipped] = useState(false);
  useEffect(() => { try { setSkipped(localStorage.getItem(SKIP_KEY) === "1"); } catch { /* private mode */ } }, []);
  if (profile === undefined) return null;
  if (profile) return <BlueprintCard key={JSON.stringify(profile)} profile={profile} goalId={goalId} wide />;
  if (skipped) return null;
  return <ProfileSetup onSaved={setProfile} onSkip={() => { setSkipped(true); try { localStorage.setItem(SKIP_KEY, "1"); } catch { /* private mode */ } }} />;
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
  return new Date(t).toLocaleString("en-US", time ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
}

interface Dash {
  learning: { goalId: string; title: string; mastery: number; dueReviews: number; nextTopic: string; ready: boolean }[];
  interview: { goalId: string; title: string; questions: number; confident: number; practiceAgain: number }[];
  applications: { byStatus: Record<string, number>; followUpsDue: { applicationId: string; company: string; role: string; appliedAt: string }[]; upcomingInterviews: { applicationId: string; company: string; role: string; at: string }[] };
  jobs: { searches: number; newMatches: number; topMatches: { listingId: string; title: string; company: string; score: number }[] };
  resume: { hasResume: boolean; bullets: { strong: number; good: number; weak: number } };
  tests: { latest: { id: string; goalId: string; title: string; score: number; submittedAt: string }[] };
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

export function Dashboard() {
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
      <CareerStart goalId={d.interview[0]?.goalId} />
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
        action={<Go href="/jobs">Open tracker</Go>}>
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

    </div>
  );
}
