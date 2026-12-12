// Curated role x level x region interview blueprints (static, no LLM). Grounded in docs/HIRING-STRATEGY.md: structured
// interviews scored on rubrics, STAR answers with metrics, Amazon-style behavioral rounds, India fresher aptitude tests.
import type { BlueprintRound, CareerLevel, CareerProfile, InterviewBlueprint, Region, RoleFamily } from "@/lib/types";

export const ROLE_FAMILIES: RoleFamily[] = ["software", "data", "product", "design", "sales", "marketing", "operations", "other"];
export const CAREER_LEVELS: CareerLevel[] = ["fresher", "mid", "senior", "staff", "manager"];
export const REGIONS: Region[] = ["india", "global"];

type R = BlueprintRound;
const r = (id: string, name: string, what: string, scoredOn: string[], prepTopics: string[], questionTypes: R["questionTypes"], weight: number): R =>
  ({ id, name, what, scoredOn, prepTopics, questionTypes, weight });

const senior = (l: CareerLevel) => l === "senior" || l === "staff" || l === "manager";

// ---- shared rounds ----
const aptitude = r("aptitude", "Online aptitude test",
  "Timed online test, common in campus and service-company hiring in India; it screens candidates out before any interview.",
  ["Speed", "Accuracy under time limits"],
  ["Quantitative aptitude", "Logical reasoning", "Verbal ability"], ["technical"], 2);

const screen = (region: Region) => region === "india"
  ? r("screen", "Recruiter screen", "Short call on background, role fit, notice period, current and expected CTC, and location.",
    ["Clear summary of your background", "Notice period and joining date", "Realistic CTC expectations"],
    ["Tell me about yourself", "Notice period and CTC answers"], ["role"], 1)
  : r("screen", "Recruiter screen", "Short call on background, motivation, location and work authorization, and salary range.",
    ["Clear summary of your background", "Motivation for this role", "Location and work authorization"],
    ["Tell me about yourself", "Why this company"], ["role"], 1);

const behavioral = (level: CareerLevel, region: Region): R => {
  if (level === "fresher") return region === "india"
    ? r("hr", "HR interview", "Motivation, attitude, flexibility on location and shifts, and long-term plans.",
      ["Communication", "Motivation for the company", "Specific examples from projects, internships or college"],
      ["Tell me about yourself", "Why this company", "Strengths and weaknesses with examples"], ["behavioral", "role"], 1)
    : r("behavioral", "Behavioral interview", "Past-behaviour questions answered from projects, internships, part-time work or college.",
      ["STAR structure", "Your own actions", "Specific results and what you learned"],
      ["STAR stories from projects and internships", "Teamwork and conflict", "Why this company"], ["behavioral", "role"], 2);
  if (level === "manager") return r("behavioral", "Leadership behavioral", "Structured questions on how you lead people, handle conflict and make hard calls; Amazon-style loops ask 2-3 questions per Leadership Principle.",
    ["STAR stories with metrics", "Ownership of failures", "Judgment and trade-offs", "Developing people"],
    ["Leadership stories with metrics", "Handling underperformance", "A decision you got wrong"], ["behavioral"], 3);
  return r("behavioral", senior(level) ? "Behavioral and leadership" : "Behavioral interview",
    "Structured past-behaviour questions scored against a rubric; Amazon-style loops ask 2-3 questions per Leadership Principle and expect failures as well as wins.",
    ["STAR structure", "Specific, measurable results", "Ownership", senior(level) ? "Leading without authority" : "Learning from mistakes"],
    senior(level) ? ["STAR stories with metrics", "Influence and conflict", "Ownership of a failure"] : ["STAR stories with metrics", "Conflict with a teammate", "A project that went wrong"],
    ["behavioral", "resume"], senior(level) ? 3 : 2);
};

const peopleRounds = (domain: string): R[] => [
  r("people", "People leadership", `Hiring, coaching, performance management and team health for ${domain ? `a ${domain}` : "your"} team.`,
    ["Concrete examples of growing people", "Handling underperformance", "Building a team"],
    ["Hiring and team building", "Coaching and feedback", "Performance management"], ["behavioral"], 3),
  r("execution", "Execution and delivery", "How you set goals, plan, track and recover delivery across a team.",
    ["Prioritisation", "Metrics you track", "Handling slips and trade-offs"],
    ["Planning and prioritisation", "Delivery metrics", "Stakeholder management"], ["behavioral", "role"], 2),
];

const roleFit = r("role", "Role and company fit", "Why this company and role, what you know about the product and how you would start.",
  ["Research on the company", "Motivation tied to the role's requirements", "Realistic first-90-days plan"],
  ["Company research", "Why this role", "First 90 days plan"], ["role"], 1);

// ---- per family ----
function software(level: CareerLevel): R[] {
  const coding = r("coding", "Coding interview", level === "fresher" ? "Data structures and algorithms problems at an easy-to-medium level, solved live or online."
    : "Live problem solving with data structures and algorithms; clean, tested code and complexity analysis.",
    ["Correctness", "Time and space complexity", "Code clarity", "Communicating your approach"],
    level === "fresher" ? ["Arrays and strings", "Hashing", "Recursion and sorting", "Linked lists, stacks and queues"]
      : ["Arrays, hashing and two pointers", "Trees and graphs", "Dynamic programming", "Complexity analysis"],
    ["technical"], level === "staff" || level === "manager" ? 1 : 3);
  if (level === "fresher") return [coding,
    r("technical", "Technical interview", "CS fundamentals and a deep dive into your projects.",
      ["Fundamentals accuracy", "Understanding of your own projects", "Clear explanations"],
      ["OOP", "DBMS and SQL", "Operating systems", "Computer networks", "Your projects"], ["technical", "resume"], 3)];
  const design = r("system_design", "System design", level === "mid" ? "Design a small service end to end: APIs, data model, scaling basics."
    : "Open-ended design of a large system: requirements, components, data, scaling and failure modes.",
    ["Clarifying requirements", "Sound components and data flow", "Scaling and trade-offs", "Failure handling"],
    level === "staff" ? ["Distributed systems trade-offs", "Data modeling at scale", "Reliability and observability", "Multi-team architecture"]
      : ["APIs and data modeling", "Caching and databases", "Scaling and load balancing", "Queues and async processing"],
    ["system_design"], level === "mid" ? 2 : 3);
  if (level === "mid" || level === "senior") return [coding, design];
  if (level === "staff") return [design, coding,
    r("tech_leadership", "Technical leadership", "Deep dive into past projects you led: scope, ambiguity, technical strategy and cross-team influence.",
      ["Scope and impact", "Technical judgment", "Influence across teams", "Raising the bar for others"],
      ["Leading cross-team projects", "Technical strategy and trade-offs", "Mentoring engineers"], ["behavioral", "resume"], 3)];
  return [...peopleRounds("engineering"), { ...design, name: "Architecture", weight: 2 }, coding];
}

function data(level: CareerLevel): R[] {
  const sql = r("sql", "SQL and coding", "Write SQL (joins, aggregations, window functions) and Python for data tasks.",
    ["Correct queries", "Edge cases (NULLs, duplicates)", "Readable code"], ["SQL joins and aggregations", "Window functions", "Python and pandas"], ["technical"], 3);
  const stats = r("stats", "Statistics and ML fundamentals", "Probability, statistics, experimentation and core machine learning concepts.",
    ["Correct reasoning", "Knowing assumptions and limits", "Explaining simply"],
    ["Probability and statistics", "A/B testing and experimentation", "Machine learning fundamentals", "Model evaluation metrics"], ["technical"], 3);
  const kase = r("case", "Analytics case", "A business problem: define metrics, form hypotheses, choose an analysis and recommend an action.",
    ["Structured approach", "Metric choice", "Business judgment"], ["Metric definition", "Root-cause analysis", "Product analytics case"], ["role", "technical"], 2);
  if (level === "fresher") return [sql, stats, { ...kase, weight: 1 }];
  if (level === "manager") return [...peopleRounds("data"), { ...kase, name: "Data strategy", prepTopics: ["Data strategy and roadmaps", "Metric definition", "Prioritising analytics work"] }, stats];
  return [sql, stats, kase, ...(level === "staff" ? [r("tech_leadership", "Technical leadership", "Past projects you led: data platform or modeling decisions with cross-team impact.",
    ["Scope and impact", "Technical judgment", "Influence"], ["Leading data projects", "Modeling and platform trade-offs"], ["behavioral", "resume"], 3)] : [])];
}

// ---- ML variants of data/software (detected from the job or profile title) ----
export type BlueprintVariant = "ml_engineer" | "data_scientist";
const MLE_RE = /\b(machine[- ]learning engineer\w*|ml engineer\w*|mle|ai(?:\/ml)? engineer|ml\/ai engineer|mlops|applied (?:ml |ai )?scientist|deep[- ]learning engineer|nlp engineer|computer vision engineer|ml platform|research engineer|llm engineer|genai engineer)\b/i;
const DS_RE = /\b(data scientist|decision scientist|product data scien\w*|data science)\b/i;
const ROLE_NOUN = /\b(analyst|engineer|developer|manager|designer|scientist|consultant|associate|executive|lead|architect|specialist)\b/i;

/** ML variant named by the first title that names a role (goal/job title first, then the profile's target title). */
export function blueprintVariant(...titles: (string | null | undefined)[]): BlueprintVariant | null {
  for (const t of titles) {
    if (!t?.trim()) continue;
    if (MLE_RE.test(t)) return "ml_engineer";
    if (DS_RE.test(t)) return "data_scientist";
    if (ROLE_NOUN.test(t)) return null;
  }
  return null;
}

function mlEngineer(level: CareerLevel): R[] {
  const oa = r("online_assessment", "Online assessment (coding)", "Timed DSA problems on a platform like HackerRank or CodeSignal before the onsite loop.",
    ["Correctness on hidden tests", "Time and space complexity", "Speed"],
    ["Arrays, hashing and two pointers", "Trees and graphs", "Dynamic programming"], ["technical"], level === "fresher" ? 3 : 2);
  const fundamentals = r("ml_fundamentals", "ML fundamentals", "Core machine learning theory: bias-variance, regularisation, metrics, tree ensembles, deep learning basics.",
    ["Correct concepts", "Knowing when a method fails", "Choosing metrics for the problem"],
    ["Bias-variance and regularisation", "Model evaluation metrics (precision/recall, AUC)", "Tree ensembles (XGBoost, LightGBM)", "Imbalanced classification", "Neural network basics"], ["technical"], 3);
  const mlCoding = r("ml_coding", "ML coding", "Implement an algorithm from scratch (logistic regression, k-means, a decision tree split) or a pandas/NumPy data task.",
    ["Working code", "Vectorised NumPy/pandas", "Testing on a small example"],
    ["Implement logistic regression from scratch", "K-means and k-NN from scratch", "pandas data wrangling"], ["technical"], 3);
  const design = r("ml_system_design", "ML system design", level === "mid" ? "Design an ML system end to end (e.g. fraud detection, recommendations): data, features, model, serving, monitoring."
    : "Open-ended ML system design at scale: problem framing, data and labels, features, model choice, offline/online evaluation, serving, monitoring and iteration.",
    ["Problem framing and metrics", "Data, labels and features", "Model choice and trade-offs", "Serving, latency and monitoring"],
    ["ML system design framework", "Feature stores and training/serving skew", "Online vs offline evaluation and A/B tests", "Recommendation and ranking systems"], ["system_design"], level === "mid" ? 2 : 3);
  const project = r("ml_project", "ML project deep dive", "Walk through an ML project you built: problem, data, model choices, evaluation, impact and what you would change.",
    ["Your own decisions", "Evaluation rigour", "Measured impact"], ["Your ML projects end to end", "Explaining model trade-offs"], ["resume", "technical"], 2);
  const mlops = r("mlops", "MLOps and production", "Taking models to production: pipelines, experiment tracking, deployment, monitoring and retraining.",
    ["Reproducibility", "Deployment and monitoring", "Handling drift"],
    ["MLflow and experiment tracking", "Docker and Kubernetes for model serving", "Model monitoring and drift", "Airflow / Spark pipelines"], ["technical"], level === "fresher" ? 1 : 2);
  if (level === "fresher") return [oa, fundamentals, mlCoding, project, mlops];
  if (level === "manager") return [...peopleRounds("ML"), { ...design, name: "ML architecture" }, project];
  return [oa, fundamentals, mlCoding, design, project, mlops,
    ...(level === "staff" ? [r("tech_leadership", "Technical leadership", "ML initiatives you led: platform and modeling strategy with cross-team impact.",
      ["Scope and impact", "Technical judgment", "Influence"], ["Leading ML projects", "ML platform trade-offs"], ["behavioral", "resume"], 3)] : [])];
}

function dataScientist(level: CareerLevel): R[] {
  const sql = r("sql", "SQL and Python", "SQL (joins, aggregations, window functions) and Python/pandas for analysis.",
    ["Correct queries", "Edge cases (NULLs, duplicates)", "Readable code"], ["SQL joins and aggregations", "Window functions", "Python and pandas"], ["technical"], 3);
  const stats = r("stats", "Statistics and probability", "Probability puzzles, distributions, hypothesis testing, confidence intervals and experiment design.",
    ["Correct reasoning", "Assumptions and limits", "Explaining simply"],
    ["Probability and distributions", "Hypothesis testing and p-values", "Confidence intervals and power"], ["technical"], 3);
  const ml = r("ml", "Machine learning", "Applied modeling: choosing a model, features, validation, metrics and interpreting results.",
    ["Sound modeling choices", "Validation and leakage", "Metric choice"],
    ["Machine learning fundamentals", "Model evaluation metrics", "Feature engineering", "Tree ensembles (XGBoost, LightGBM)"], ["technical"], 3);
  const kase = r("product_case", "Product / case", "A product question: define success metrics, design an A/B test, diagnose a metric change and recommend.",
    ["Metric choice", "Experiment design", "Business judgment"], ["Product metrics", "A/B testing and experimentation", "Diagnosing metric changes"], ["role", "technical"], level === "fresher" ? 2 : 3);
  if (level === "manager") return [...peopleRounds("data science"), kase, ml];
  return [sql, stats, ml, kase, ...(level === "staff" ? [r("tech_leadership", "Technical leadership", "Data science work you led with cross-team impact.",
    ["Scope and impact", "Technical judgment", "Influence"], ["Leading data science projects", "Experimentation strategy"], ["behavioral", "resume"], 3)] : [])];
}

function product(level: CareerLevel): R[] {
  const sense = r("product_sense", "Product sense", "Design or improve a product for a user group: users, problems, solutions, prioritisation.",
    ["User empathy", "Structured thinking", "Creative but grounded solutions", "Prioritisation"],
    ["Product sense frameworks", "User segmentation", "Prioritisation"], ["role"], 3);
  const exec = r("execution", "Execution and metrics", "Define success metrics, diagnose a metric drop, make trade-offs and ship.",
    ["Metric choice", "Root-cause reasoning", "Trade-off decisions"], ["Success metrics", "Diagnosing metric changes", "Trade-offs and launches"], ["role", "technical"], 3);
  const strategy = r("strategy", "Product strategy", "Market, competition and where the product should go next.",
    ["Market understanding", "Clear vision", "Sound bets"], ["Market and competitor analysis", "Product vision", "Go-to-market"], ["role"], senior(level) ? 3 : 1);
  const tech = r("technical", "Technical collaboration", "How you work with engineers: technical trade-offs, APIs and estimation.",
    ["Technical fluency", "Working with engineering"], ["Technical basics for PMs", "Estimation"], ["technical"], 1);
  if (level === "fresher") return [sense, { ...exec, name: "Analytical and estimation", prepTopics: ["Estimation questions", "Success metrics", "Product analytics"] }];
  if (level === "manager") return [...peopleRounds("product"), strategy, sense];
  return level === "mid" ? [sense, exec, tech, strategy] : [sense, exec, strategy, tech];
}

function design(level: CareerLevel): R[] {
  const portfolio = r("portfolio", "Portfolio review", "Walk through 2-3 projects: the problem, your process, decisions and outcomes.",
    ["Clear problem framing", "Your role and decisions", "Process and iteration", "Outcomes"],
    ["Portfolio storytelling", "Design process", "Measuring design outcomes"], ["resume"], 3);
  const exercise = r("exercise", "Design exercise", "A whiteboard or take-home challenge: understand users, explore options, justify a design.",
    ["User understanding", "Exploration and rationale", "Interaction and visual quality"],
    ["UX problem framing", "Interaction design", "Usability heuristics"], ["technical"], 3);
  const collab = r("collaboration", "Cross-functional collaboration", "Working with PMs and engineers, taking critique, resolving disagreement.",
    ["Collaboration", "Receiving feedback", "Influence"], ["Design critique", "Working with engineers and PMs"], ["behavioral"], 2);
  if (level === "manager") return [...peopleRounds("design"), portfolio, collab];
  if (level === "staff") return [portfolio, exercise, { ...collab, name: "Design leadership", prepTopics: ["Design systems", "Design strategy", "Influencing without authority"], weight: 3 }];
  return [portfolio, exercise, collab];
}

function sales(level: CareerLevel): R[] {
  const discovery = r("discovery", "Discovery and qualification", "How you uncover a buyer's needs, budget, authority and timeline.",
    ["Good questions", "Listening", "Qualification"], ["Discovery questions", "Qualification frameworks (BANT, MEDDIC)"], ["role"], 2);
  const objections = r("objections", "Objection handling", "Responding to pricing, timing and competitor objections.",
    ["Composure", "Reframing value", "Honesty"], ["Common objections and responses", "Value-based selling"], ["role"], 2);
  const roleplay = r("roleplay", "Role play / mock call", "A live mock call or pitch with the interviewer as the buyer.",
    ["Structure of the call", "Listening and adapting", "Clear next step"], ["Mock sales call", "Pitching the product"], ["role"], 3);
  const pipeline = r("pipeline", "Pipeline and metrics", "Your numbers: quota attainment, pipeline, conversion and forecasting.",
    ["Knowing your numbers", "Pipeline discipline", "Forecast accuracy"], ["Sales pipeline metrics", "Forecasting"], ["resume", "role"], level === "fresher" ? 1 : 3);
  if (level === "manager") return [...peopleRounds("sales"), { ...pipeline, name: "Forecasting and pipeline", prepTopics: ["Team forecasting", "Pipeline reviews", "Sales coaching"] }, roleplay];
  return [roleplay, discovery, objections, pipeline];
}

function marketing(level: CareerLevel): R[] {
  const kase = r("campaign_case", "Campaign case", "Plan a campaign or launch: audience, message, channels, budget and success metrics.",
    ["Audience insight", "Clear plan", "Measurable goals"], ["Campaign planning", "Positioning and messaging"], ["role"], 3);
  const metrics = r("metrics", "Marketing metrics", "Funnel metrics, attribution and how you judge what worked.",
    ["Metric fluency", "Analytical reasoning"], ["Funnel and conversion metrics", "Attribution", "CAC and LTV"], ["technical"], 2);
  const channels = r("channels", "Channel strategy", "Choosing and scaling channels: SEO, paid, content, lifecycle, partnerships.",
    ["Channel knowledge", "Prioritisation", "Experimentation"], ["SEO and content", "Paid acquisition", "Lifecycle marketing"], ["technical", "role"], 2);
  const past = r("past_work", "Past work deep dive", "Walk through campaigns you ran and their results.",
    ["Your own contribution", "Results with numbers"], ["Campaign results storytelling"], ["resume"], 2);
  if (level === "manager") return [...peopleRounds("marketing"), kase, channels];
  return level === "fresher" ? [kase, channels, metrics] : [kase, metrics, channels, past];
}

function operations(level: CareerLevel): R[] {
  const kase = r("case", "Case and estimation", "A business or operations case and quick estimation questions.",
    ["Structured approach", "Sound assumptions", "Clear recommendation"], ["Case interview frameworks", "Market sizing and estimation"], ["role"], 3);
  const tools = r("tools", "Excel and SQL", "Spreadsheet and SQL tasks: lookups, pivots, aggregations, basic modeling.",
    ["Correctness", "Speed", "Clean structure"], ["Excel lookups and pivot tables", "SQL basics", "Data cleaning"], ["technical"], 3);
  const process = r("process", "Process improvement", "How you find and fix inefficiencies: mapping a process, metrics, rollout.",
    ["Root-cause analysis", "Measurable improvement", "Change management"], ["Process mapping", "Lean and root-cause analysis", "Operational KPIs"], ["role", "behavioral"], 2);
  if (level === "manager") return [...peopleRounds("operations"), process, kase];
  return [kase, tools, process];
}

function other(level: CareerLevel): R[] {
  const knowledge = r("role_knowledge", "Role knowledge", "Questions on the core skills and tools the job description asks for.",
    ["Accurate knowledge", "Practical examples"], ["Core skills from the job description", "Tools of the role"], ["technical", "role"], 3);
  if (level === "manager") return [...peopleRounds(""), knowledge];
  return [knowledge, { ...roleFit, weight: 2 }];
}

const FAMILY: Record<RoleFamily, (l: CareerLevel) => R[]> = { software, data, product, design, sales, marketing, operations, other };
const APTITUDE_FAMILIES = new Set<RoleFamily>(["software", "data", "operations"]);

const NOTES = (f: RoleFamily, level: CareerLevel, region: Region): string[] => [
  "Structured interviews score every candidate against the same rubric: practise answers against what each round is scored on.",
  "Answer behavioral questions as STAR stories (situation, task, action, result) with a number in the result where you have one.",
  ...(senior(level) ? ["Expect questions about failures and disagreements as well as wins; interviewers look for ownership and what you changed."] : []),
  ...(level === "fresher" ? ["Interviewers probe your own projects in depth: be ready to explain every line on your resume."] : []),
  ...(level === "fresher" && region === "india" && APTITUDE_FAMILIES.has(f) ? ["Service-company hiring (e.g. TCS NQT, Infosys) eliminates many candidates at the aptitude test: practise it under time limits."] : []),
  ...(region === "india" ? ["Have a clear answer on notice period and expected CTC; many postings prefer immediate joiners."] : []),
  ...(region === "global" ? ["Be ready to state your location and work authorization early, usually in the recruiter screen."] : []),
];

const ML_FAMILIES = new Set<RoleFamily>(["data", "software", "other"]);
const ML_NOTES: Record<BlueprintVariant, string> = {
  ml_engineer: "ML engineer loops test coding, ML theory and production: expect a DSA online assessment, ML coding from scratch and, from mid-level, ML system design.",
  data_scientist: "Data scientist loops weigh SQL, statistics and product sense: practise A/B test design and metric questions as much as modeling.",
};

/**
 * The blueprint for a role family x level x region. Rounds are in interview order; `weight` (1-3) ranks importance.
 * `title` (job or target title, most specific first) picks the ML engineer / data scientist variant for data,
 * software and other families.
 */
export function getBlueprint(roleFamily: RoleFamily, level: CareerLevel, region: Region, ...titles: (string | null | undefined)[]): InterviewBlueprint {
  const variant = ML_FAMILIES.has(roleFamily) ? blueprintVariant(...titles) : null;
  const core = variant === "ml_engineer" ? mlEngineer(level) : variant === "data_scientist" ? dataScientist(level) : FAMILY[roleFamily](level);
  const rounds = [
    ...(level === "fresher" && region === "india" && APTITUDE_FAMILIES.has(roleFamily) ? [aptitude] : [screen(region)]),
    ...core,
    ...(core.some((x) => x.id === "behavioral") ? [] : [behavioral(level, region)]),
    ...(level === "fresher" || roleFamily === "other" ? [] : [roleFit]),
  ];
  const notes = NOTES(roleFamily, level, region);
  return { roleFamily, level, region, rounds, notes: variant ? [ML_NOTES[variant], ...notes] : notes, ...(variant ? { variant } : {}) };
}

/** Prep topics, most important rounds first (stable within a weight), deduped. */
export function prepTopics(b: InterviewBlueprint, max = 8): string[] {
  const rounds = b.rounds.map((x, i) => ({ x, i })).sort((a, c) => c.x.weight - a.x.weight || a.i - c.i).map((y) => y.x);
  return [...new Set(rounds.flatMap((x) => x.prepTopics))].slice(0, max);
}

// ---- profile inference for goals made before the user filled a profile ----
const FAMILY_RE: [RoleFamily, RegExp][] = [
  ["data", /\b(data (scien|analy|engineer)\w*|analytics|machine learning|ml engineer|bi analyst|statistic\w*)\b/i],
  ["product", /\bproduct (manager|owner|management)\b/i],
  ["product", /\b(APM|PM)\b/],
  ["design", /\b(designer|ux|ui\/ux|product design|interaction design)\b/i],
  ["sales", /\b(sales|account executive|business development|sdr|bdr|account manager)\b/i],
  ["marketing", /\b(marketing|growth|seo|content strateg\w*|brand)\b/i],
  ["operations", /\b(operations|ops analyst|business analyst|supply chain|logistics|analyst)\b/i],
  ["software", /\b(software|developer|engineer|programmer|sde|swe|frontend|backend|full[- ]?stack|devops|sre)\b/i],
];
const LEVEL_RE: [CareerLevel, RegExp][] = [
  ["manager", /\b(engineering manager|head of|director|manager)\b/i],
  ["staff", /\b(staff|principal|architect)\b/i],
  ["senior", /\b(senior|sr\.?|lead)\b/i],
  ["fresher", /\b(fresher|graduate|intern|entry[- ]level|campus|trainee|junior)\b/i],
];
const INDIA = /\b(india|bengaluru|bangalore|hyderabad|pune|chennai|gurgaon|gurugram|noida|mumbai|delhi|kolkata|lpa|naukri)\b|₹/i;

/** A best-guess profile from a goal's job title/text and level (no LLM); used only when the user has no profile. */
export function inferProfile(text: string, goalLevel: "beginner" | "intermediate" | "advanced"): Pick<CareerProfile, "roleFamily" | "level" | "region"> & { roleTitle?: string } {
  const title = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const family = (t: string) => FAMILY_RE.find(([, re]) => re.test(t))?.[0];
  const roleFamily = family(title) ?? family(text.slice(0, 2000)) ?? "other";
  const level = LEVEL_RE.find(([, re]) => re.test(title))?.[0] ?? (goalLevel === "beginner" ? "fresher" : goalLevel === "advanced" ? "senior" : "mid");
  return { roleFamily, level, region: INDIA.test(text.slice(0, 4000)) ? "india" : "global", ...(blueprintVariant(title) ? { roleTitle: title.slice(0, 120) } : {}) };
}

/** PLAN prompt block for job/interview goals: the rounds to expect, most important first, and their prep topics. */
export function blueprintPlanText(b: InterviewBlueprint): string {
  const rounds = b.rounds.map((x, i) => ({ x, i })).sort((a, c) => c.x.weight - a.x.weight || a.i - c.i).map((y) => y.x);
  const role = b.variant === "ml_engineer" ? "machine learning engineer" : b.variant === "data_scientist" ? "data scientist" : b.roleFamily;
  return `Interview rounds for a ${b.level} ${role} role (${b.region}), most important first:\n` +
    rounds.map((x) => `- ${x.name} (scored on: ${x.scoredOn.join(", ")}): ${x.prepTopics.join("; ")}`).join("\n") + "\n" +
    `Plan interview-first: build the topics from these rounds' prep topics, most important rounds first, merged with the ` +
    `skills the job requires (name a topic after the job's own technology when the job names one).`;
}

/**
 * The role a goal prepares for. A pasted job decides it when it names a known role family (a backend engineer preparing
 * for a data-analyst job gets the analyst's rounds, not system design); the saved profile fills in what the job doesn't
 * say (level, region) and decides alone when there is no job. Pure.
 */
export function goalProfile(
  goal: { context: string | null; resume_text?: string | null; title: string; level: "beginner" | "intermediate" | "advanced" },
  saved: Pick<CareerProfile, "roleFamily" | "level" | "region" | "roleTitle"> | null,
): Pick<CareerProfile, "roleFamily" | "level" | "region"> & { roleTitle?: string } {
  const job = goal.context ? inferProfile(goal.context, goal.level) : null;
  if (!job || job.roleFamily === "other") return saved ?? inferProfile(goal.context ?? goal.resume_text ?? goal.title, goal.level);
  const title = goal.context!.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const levelInJob = LEVEL_RE.some(([, re]) => re.test(title));
  return { ...job, level: levelInJob || !saved ? job.level : saved.level, region: saved?.region ?? job.region };
}
