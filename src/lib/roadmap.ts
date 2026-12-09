import { q } from "@/lib/db";
import { getBlueprint, inferProfile, prepTopics } from "@/lib/blueprints";
import { topicStats } from "@/lib/feed";
import { getProfile } from "@/lib/profile";
import { getResume } from "@/lib/resume";
import { listingSkills, resumeHas } from "@/lib/skills";
import { plural } from "@/lib/text";
import { MIN_SAMPLE, profileRole, roleTrends } from "@/lib/trends";
import type { BlueprintRound, InterviewBlueprint, StoredTopic } from "@/lib/types";

/**
 * A week-by-week plan to interview-ready (no LLM): learn units (weakest goal topics, the blueprint's prep topics by round
 * weight, skill gaps vs trends), practice in Primer's own features, and applications that start a third of the way in.
 * Estimates (stated to the user as assumptions): HOURS_PER_TOPIC per learn unit, half of each week's hours for learning
 * and half for practice/applying, one quality application ~1 h.
 */
export const HOURS_PER_TOPIC = 3;
export const DEFAULT_WEEKLY_HOURS = 8;
const LEARN_SHARE = 0.5;
const MIN_WEEKS = 2, MAX_WEEKS = 26;
const WEAK_MASTERY = 0.6; // goal topics below this count as weak
const GAP_MIN_SHARE = 20; // a skill in >= 20% of postings the resume doesn't show is a gap
const MAX_WEAK = 5, MAX_GAPS = 5;
const PRE_APPLY_ROUNDS = new Set(["screen"]); // rounds whose prep must be done before the first application goes out

export type RoadmapWeek = { n: number; focus: string; learn: string[]; practice: string[]; apply: string[]; milestone: string };
export type Roadmap = { weeks: RoadmapWeek[]; targetDate: string; assumptions: string[] };
export type RoadmapInput = {
  blueprint: InterviewBlueprint; weakTopics: string[]; gaps: string[]; weeklyHours: number;
  weeks?: number | null; targetDate?: string | null; goalId?: string | null; today: Date;
};

type Unit = { topic: string; group: string; round?: BlueprintRound };
const DAY = 86_400_000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const dayNum = (iso: string) => Math.floor(Date.parse(iso.slice(0, 10)) / DAY); // UTC day number of a YYYY-MM-DD

/** Practice for a round, linked to the feature that drills it. */
function practiceFor(round: BlueprintRound | undefined, goalId: string | null | undefined): string[] {
  const test = goalId ? `Practice test on this week's topics (/goals/${goalId}/test)` : "Practice test on this week's topics (create a goal for this role, then use its Test tab)";
  if (!round) return [test];
  return round.questionTypes.map((t) =>
    t === "behavioral" ? `Write or refine 2 STAR stories for "${round.name}" (/stories)`
    : t === "resume" ? `Rehearse your resume and project walkthrough for "${round.name}" (/resume, /profiles)`
    : t === "technical" ? test
    : `Rubric-scored mock: "${round.name}" (/mock)`);
}

export function buildRoadmap(i: RoadmapInput): Roadmap {
  const b = i.blueprint;
  const byWeight = b.rounds.map((r, k) => ({ r, k })).sort((a, c) => c.r.weight - a.r.weight || a.k - c.k).map((x) => x.r);
  const preApply = new Set(b.rounds.filter((r) => PRE_APPLY_ROUNDS.has(r.id)).flatMap((r) => r.prepTopics));
  const seen = new Set<string>();
  const units: Unit[] = [
    ...i.weakTopics.map((topic) => ({ topic, group: "Weakest goal topics" })),
    ...prepTopics(b, 99).map((topic) => { const round = (preApply.has(topic) ? b.rounds.find((r) => PRE_APPLY_ROUNDS.has(r.id)) : byWeight.find((r) => r.prepTopics.includes(topic)))!; return { topic, group: round.name, round }; }),
    ...i.gaps.map((topic) => ({ topic, group: "Skills postings ask for" })),
  ].filter((u) => !seen.has(u.topic.toLowerCase()) && !!seen.add(u.topic.toLowerCase()))
    .sort((a: Unit, c: Unit) => Number(!preApply.has(a.topic)) - Number(!preApply.has(c.topic))); // stable: screen prep first

  const hours = clamp(i.weeklyHours, 1, 80);
  const perWeek = Math.max(1, Math.floor((hours * LEARN_SHARE) / HOURS_PER_TOPIC));
  const needed = clamp(Math.ceil(units.length / perWeek) + 1, MIN_WEEKS, MAX_WEEKS); // +1: final mock-loop week
  // Days to the target in calendar days (today = 0, not passed); a date this week or earlier gives a 1-week plan.
  const daysLeft = i.targetDate ? dayNum(i.targetDate) - dayNum(isoDay(i.today)) : null;
  const fromDate = daysLeft === null ? null : Math.max(1, Math.ceil(daysLeft / 7));
  const passed = daysLeft !== null && daysLeft < 0, tooFar = fromDate !== null && fromDate > 52;
  const total = clamp(i.weeks ?? fromDate ?? needed, 1, 52);
  const learnWeeks = Math.max(1, total - 1);
  const applyFrom = total > 1 ? Math.max(2, Math.round(total / 3)) : 1; // week 1 preps the recruiter screen before any application
  const appsPerWeek = clamp(Math.round(hours / 4), 2, 5); // fewer, better: 2-5 tailored applications a week

  let sent = 0, mocks = 0;
  const weeks = Array.from({ length: total }, (_, k): RoadmapWeek => {
    const n = k + 1;
    const final = total > 1 && n === total;
    const mine = final ? [] : units.slice(Math.floor((k * units.length) / learnWeeks), Math.floor(((k + 1) * units.length) / learnWeeks));
    const groups = [...new Set(mine.map((u) => u.group))];
    const rounds = [...new Set(mine.map((u) => u.round))];
    const finalMocks = clamp(5 - mocks, 2, 5);
    const practice = final
      ? [`${finalMocks} full mock interviews across your top rounds (/mock)`, "Review your story bank and weakest answers (/stories)"]
      : [...new Set(rounds.flatMap((r) => practiceFor(r, i.goalId)))];
    mocks += final ? finalMocks : practice.filter((p) => p.includes("(/mock)")).length;
    const applying = n >= applyFrom;
    const apps = !applying ? 0 : n === applyFrom ? Math.max(1, Math.floor(appsPerWeek / 2)) : appsPerWeek;
    sent += apps;
    const apply = !applying
      ? n === 1 ? ["Shortlist 10 target postings and save a daily search (/jobs)", "Bring your resume up to date (/resume)"] : ["Add 3-5 fresh postings to your shortlist (/jobs)"]
      : [`${plural(apps, "quality application")}: tailored resume + company brief each (/jobs)`, "Ask one contact for a referral at a target company",
        ...(n > applyFrom ? ["Follow up on applications sent 7+ days ago with no reply (/jobs tracker)"] : [])];
    return {
      n, focus: final ? "Mock interviews and final review" : groups.slice(0, 2).join(" + ") || "Review and practice",
      learn: mine.map((u) => u.topic), practice, apply,
      milestone: final ? `Interview-ready: ${mocks}+ mocks done, ${plural(sent, "application")} sent`
        : `${mine.length ? `Can explain and answer questions on ${plural(mine.length, "topic")}` : "Review done"}${sent ? `; ${plural(sent, "application")} sent` : ""}`,
    };
  });

  // The user's own date whenever it can be planned for (also with ?weeks=); otherwise the plan's end.
  const ownDate = !!i.targetDate && !passed && !tooFar;
  const target = ownDate ? i.targetDate!.slice(0, 10) : isoDay(new Date(i.today.getTime() + total * 7 * DAY));
  const needHours = Math.ceil((units.length * HOURS_PER_TOPIC) / LEARN_SHARE / learnWeeks);
  return {
    weeks, targetDate: target,
    assumptions: [
      `${hours} hours a week: about half for learning (~${HOURS_PER_TOPIC} h per topic), half for practice and applications.`,
      ...(passed ? ["The target date has passed: planned one week from today."] : []),
      ...(tooFar ? [`Your target date is more than a year away: this plan covers the first 52 weeks (to ${target}).`] : []),
      ...(ownDate && i.weeks != null && i.weeks !== fromDate ? [`Planned ${plural(total, "week")} as asked; your target date stays ${target}.`] : []),
      ...(needHours > hours ? [`${plural(units.length, "topic")} in ${plural(learnWeeks, "learning week")} needs about ${needHours} h/week; add hours or move the date.`] : []),
      `Applications start in week ${applyFrom}: a few tailored ones beat many generic ones (~200 applications per hire industry-wide).`,
      "Plans 3-5 rubric-scored mocks per target role: pass rates roughly double after 3-5 mocks.",
    ],
  };
}

/** Load the inputs for a user (profile, else the goal's inferred profile; goal topic mastery; resume gaps vs trends). */
export async function userRoadmap(userId: string, opts: { goalId?: string | null; weeks?: number | null }): Promise<Roadmap | "no_goal" | null> {
  const goal = opts.goalId ? (await q<{ title: string; context: string | null; level: "beginner" | "intermediate" | "advanced"; topics: StoredTopic[] }>(
    `SELECT title, context, level, topics FROM goals WHERE id = $1 AND user_id = $2`, [opts.goalId, userId]))[0] : null;
  if (opts.goalId && !goal) return "no_goal";
  const saved = await getProfile(userId);
  const profile = saved ?? (goal ? { roleTitle: "", ...inferProfile(goal.context ?? goal.title, goal.level), weeklyHours: null, targetDate: null } : null);
  if (!profile) return null;
  const blueprint = getBlueprint(profile.roleFamily, profile.level, profile.region, goal?.title, profile.roleTitle);
  const assumptions: string[] = [];
  if (!saved) assumptions.push("No career profile: role and level were inferred from the goal.");
  if (saved?.weeklyHours == null) assumptions.push(`No weekly hours set: assumed ${DEFAULT_WEEKLY_HOURS}.`);

  const weakTopics = goal ? (await topicStats(opts.goalId!, goal.topics)).filter((t) => t.mastery < WEAK_MASTERY)
    .sort((a, b) => a.mastery - b.mastery || a.order - b.order).slice(0, MAX_WEAK).map((t) => t.name) : [];
  if (!goal) assumptions.push("No goal selected: weakest topics are not included.");

  const role = profileRole(profile);
  const { resume } = await getResume(userId);
  const posting = goal?.context?.trim();
  let gaps: string[] = [];
  if (!resume) assumptions.push("No resume: skill gaps are not included.");
  else if (posting) {
    gaps = [...new Set(listingSkills(posting, "").filter((t) => t.lexicon && !resumeHas(resume, t.term)).map((t) => t.term))].slice(0, MAX_GAPS);
    assumptions.push("Skill gaps: skills this goal's job posting names that your resume doesn't show.");
  } else if (!role) assumptions.push("No target title: skill gaps vs job postings are not included.");
  else {
    const t = await roleTrends(role);
    if (t.sampleSize < MIN_SAMPLE) assumptions.push(`Only ${t.sampleSize} recent postings for "${role.query}": skill gaps are not included.`);
    else {
      gaps = t.skills.filter((s) => s.share >= GAP_MIN_SHARE && !resumeHas(resume, s.skill)).slice(0, MAX_GAPS).map((s) => s.skill);
      assumptions.push(`Skill gaps: skills in ${GAP_MIN_SHARE}%+ of ${t.sampleSize} recent "${role.query}" postings that your resume doesn't show.`);
    }
  }
  const plan = buildRoadmap({ blueprint, weakTopics, gaps, weeklyHours: saved?.weeklyHours ?? DEFAULT_WEEKLY_HOURS,
    weeks: opts.weeks, targetDate: saved?.targetDate, goalId: opts.goalId, today: new Date() });
  return { ...plan, assumptions: [...plan.assumptions, ...assumptions] };
}
