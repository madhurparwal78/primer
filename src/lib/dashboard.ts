import { q } from "@/lib/db";
import { masteryOf } from "@/lib/feed";
import { getResume } from "@/lib/resume";
import { scoreBullet } from "@/lib/bullet-coach";
import { coverageOf } from "@/lib/stories";
import type { ApplicationStatus, Competency, Dashboard } from "@/lib/types";

const MASTERED = 0.7; // nextTopic = first topic (curriculum order) below this

type GoalRow = { id: string; title: string; kind: string; items: number; topics: { name: string; order: number }[] };
type Act = { goalId: string; topic: string; correct: number; wrong: number; gotIt: number; notYet: number };

/** Per goal: mean topic mastery (unanswered topics count 0) and the first not-yet-mastered topic. Pure. */
export function goalProgress(topics: { name: string; order: number }[], activity: Omit<Act, "goalId">[]) {
  const m = new Map(activity.map((a) => [a.topic, masteryOf(a)]));
  const names = topics.length ? [...topics].sort((a, b) => a.order - b.order).map((t) => t.name) : [...m.keys()];
  const mastery = names.length ? names.reduce((n, t) => n + (m.get(t) ?? 0), 0) / names.length : 0;
  return { mastery: Math.round(mastery * 100) / 100, nextTopic: names.find((t) => (m.get(t) ?? 0) < MASTERED) ?? null };
}

/** Mock history (newest first, unfinished = null) → count, last finished total, last 5 finished totals oldest first. Pure. */
export function mockStats(totalsNewestFirst: (number | null)[]): Dashboard["mocks"] {
  const done = totalsNewestFirst.filter((t): t is number => t !== null);
  const trend = done.slice(0, 5).reverse();
  return { count: totalsNewestFirst.length, lastTotal: done[0] ?? null, trend, change: trend.length >= 2 ? trend.at(-1)! - trend[0] : null };
}

/** Everything the home screen shows, in one round trip of parallel queries. */
export async function getDashboard(userId: string): Promise<Dashboard> {
  const [goals, activity, due, interview, byStatus, followUps, interviews, [jobCounts], topMatches, { resume }, tests, storyTags, mocks] = await Promise.all([
    q<GoalRow>(
      `SELECT g.id, g.title, g.kind, (SELECT count(*)::int FROM goal_items gi WHERE gi.goal_id = g.id) AS items,
              coalesce((SELECT jsonb_agg(jsonb_build_object('name', t->>'name', 'order', coalesce((t->>'order')::int, 0)))
                          FROM jsonb_array_elements(coalesce(g.topics, '[]'::jsonb)) t), '[]') AS topics
         FROM goals g WHERE g.user_id = $1 ORDER BY g.created_at DESC`, [userId]),
    q<Act>(
      `SELECT "goalId", topic, sum(correct)::int AS correct, sum(wrong)::int AS wrong, sum("gotIt")::int AS "gotIt", sum("notYet")::int AS "notYet" FROM (
         SELECT i.goal_id AS "goalId", gi.topic,
                count(*) FILTER (WHERE i.kind = 'quiz_correct') AS correct, count(*) FILTER (WHERE i.kind = 'quiz_wrong') AS wrong,
                count(*) FILTER (WHERE i.kind = 'got_it') AS "gotIt", count(*) FILTER (WHERE i.kind = 'not_yet') AS "notYet"
           FROM interactions i LEFT JOIN quiz_questions qq ON qq.id = i.quiz_id
           JOIN goal_items gi ON gi.goal_id = i.goal_id AND gi.item_id = coalesce(i.item_id, qq.item_id)
          WHERE i.user_id = $1 AND i.kind IN ('quiz_correct', 'quiz_wrong', 'got_it', 'not_yet') AND gi.topic IS NOT NULL
          GROUP BY 1, 2
         UNION ALL
         SELECT i.goal_id, iq.topic, 0, 0, count(*) FILTER (WHERE i.kind = 'confident'), count(*) FILTER (WHERE i.kind = 'practice_again')
           FROM interactions i JOIN interview_questions iq ON iq.id = i.question_id
          WHERE i.user_id = $1 GROUP BY 1, 2) x
       GROUP BY 1, 2`, [userId]),
    // Due reviews: quizzes on cards already viewed in that goal and never answered right (the feed's review pool).
    q<{ goalId: string; n: number }>(
      `SELECT v.goal_id AS "goalId", count(DISTINCT qq.id)::int AS n
         FROM (SELECT DISTINCT goal_id, item_id FROM interactions WHERE user_id = $1 AND kind = 'view' AND item_id IS NOT NULL) v
         JOIN quiz_questions qq ON qq.item_id = v.item_id
         JOIN content_items ci ON ci.id = qq.item_id AND ci.hidden_at IS NULL
        WHERE NOT EXISTS (SELECT 1 FROM interactions a WHERE a.user_id = $1 AND a.quiz_id = qq.id AND a.kind = 'quiz_correct')
        GROUP BY 1`, [userId]),
    q<{ goalId: string; questions: number; confident: number; practiceAgain: number }>(
      `SELECT iq.goal_id AS "goalId", count(*)::int AS questions,
              count(*) FILTER (WHERE last.kind = 'confident')::int AS confident, count(*) FILTER (WHERE last.kind = 'practice_again')::int AS "practiceAgain"
         FROM interview_questions iq
         LEFT JOIN LATERAL (SELECT kind FROM interactions i WHERE i.question_id = iq.id AND i.user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1) last ON true
        WHERE iq.user_id = $1 GROUP BY 1`, [userId]),
    q<{ status: ApplicationStatus; n: number }>(`SELECT status, count(*)::int AS n FROM applications WHERE user_id = $1 GROUP BY 1`, [userId]),
    q<Dashboard["applications"]["followUpsDue"][number]>(
      `SELECT id AS "applicationId", company, role, applied_at AS "appliedAt" FROM applications
        WHERE user_id = $1 AND status = 'applied' AND follow_up_at <= now() ORDER BY follow_up_at LIMIT 20`, [userId]),
    q<Dashboard["applications"]["upcomingInterviews"][number]>(
      `SELECT id AS "applicationId", company, role, interview_at AS at FROM applications
        WHERE user_id = $1 AND interview_at >= now() - interval '2 hours' ORDER BY interview_at LIMIT 20`, [userId]),
    q<{ searches: number; newMatches: number }>(
      `SELECT (SELECT count(*)::int FROM job_searches WHERE user_id = $1) AS searches,
              (SELECT count(*)::int FROM job_matches WHERE user_id = $1 AND status = 'new') AS "newMatches"`, [userId]),
    q<Dashboard["jobs"]["topMatches"][number]>(
      `SELECT m.listing_id AS "listingId", l.title, l.company, m.score FROM job_matches m JOIN job_listings l ON l.id = m.listing_id
        WHERE m.user_id = $1 AND m.status IN ('new', 'saved') ORDER BY m.score DESC, m.created_at DESC LIMIT 5`, [userId]),
    getResume(userId),
    q<Dashboard["tests"]["latest"][number]>(
      `SELECT id, goal_id AS "goalId", title, round(score)::int AS score, submitted_at AS "submittedAt" FROM test_attempts
        WHERE user_id = $1 AND submitted_at IS NOT NULL ORDER BY submitted_at DESC LIMIT 5`, [userId]),
    q<{ competencies: Competency[] }>(`SELECT competencies FROM stories WHERE user_id = $1`, [userId]),
    q<{ total: number | null }>(
      `SELECT (overall->>'total')::int AS total FROM mock_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [userId]),
  ]);

  const bullets = { strong: 0, good: 0, weak: 0 };
  for (const b of [...(resume?.experience.flatMap((e) => e.bullets) ?? []), ...(resume?.projects.flatMap((p) => p.bullets) ?? [])]) {
    const label = scoreBullet(b)?.label;
    if (label) bullets[label.toLowerCase() as keyof typeof bullets]++;
  }
  const statuses: ApplicationStatus[] = ["saved", "applied", "interviewing", "offer", "rejected"];
  return {
    learning: goals.map((g) => ({
      goalId: g.id, title: g.title, ...goalProgress(g.topics, activity.filter((a) => a.goalId === g.id)),
      dueReviews: due.find((d) => d.goalId === g.id)?.n ?? 0, ready: g.items >= 5,
    })),
    interview: goals.filter((g) => g.kind === "interview").map((g) => {
      const s = interview.find((x) => x.goalId === g.id);
      return { goalId: g.id, title: g.title, questions: s?.questions ?? 0, confident: s?.confident ?? 0, practiceAgain: s?.practiceAgain ?? 0 };
    }),
    applications: {
      byStatus: Object.fromEntries(statuses.map((s) => [s, byStatus.find((x) => x.status === s)?.n ?? 0])) as Record<ApplicationStatus, number>,
      followUpsDue: followUps,
      upcomingInterviews: interviews,
    },
    jobs: { ...jobCounts, topMatches },
    resume: { hasResume: !!resume, bullets },
    tests: { latest: tests },
    stories: { count: storyTags.length, gaps: coverageOf(storyTags).gaps },
    mocks: mockStats(mocks.map((m) => m.total)),
  };
}
