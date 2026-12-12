import { keywords, resumeText, skillTerms } from "@/lib/resume";
import type { Resume } from "@/lib/types";

/**
 * Small local skills lexicon: canonical name → extra spellings. Matching is case-insensitive on word edges, except
 * one-letter / ambiguous names ("Go", "R", "C") which must be written capitalized.
 * ponytail: ~270 common tech/business/ML skills; extend the list when a real listing's skill is missed.
 */
const LEXICON: Record<string, string[]> = {
  javascript: ["js", "es6", "ecmascript"], typescript: ["ts"], python: [], java: [], kotlin: [], swift: [], "objective-c": [],
  "c++": ["cpp"], "c#": ["csharp", ".net", "dotnet"], ruby: [], rails: ["ruby on rails"], php: [], laravel: [], scala: [], rust: [],
  elixir: [], haskell: [], clojure: [], dart: [], flutter: [], perl: [], lua: [], matlab: [], julia: [], solidity: [], bash: ["shell scripting"],
  react: ["react.js", "reactjs"], "react native": [], "next.js": ["nextjs"], vue: ["vue.js", "vuejs"], nuxt: [], angular: ["angularjs"],
  svelte: [], redux: [], "node.js": ["node", "nodejs"], express: ["express.js"], nestjs: [], deno: [], graphql: [], rest: ["restful", "rest api", "rest apis"],
  grpc: [], html: ["html5"], css: ["css3"], sass: ["scss"], tailwind: ["tailwindcss", "tailwind css"], webpack: [], vite: [], jest: [],
  vitest: [], cypress: [], playwright: [], selenium: [], storybook: [], "web components": [], accessibility: ["a11y", "wcag"],
  "responsive design": ["responsive"], "design systems": ["design system"], figma: [], sketch: [], webgl: [], "three.js": ["threejs"], d3: ["d3.js"],
  django: [], flask: [], fastapi: [], spring: ["spring boot"], hibernate: [], "asp.net": [], gin: [],
  sql: [], postgresql: ["postgres"], mysql: [], sqlite: [], mongodb: ["mongo"], redis: [], cassandra: [], dynamodb: [], elasticsearch: ["opensearch"],
  kafka: [], rabbitmq: [], snowflake: [], bigquery: [], redshift: [], databricks: [], spark: ["pyspark", "apache spark"], hadoop: [], airflow: [],
  dbt: [], etl: [], "data pipelines": ["data pipeline"], "data modeling": [], pandas: [], numpy: [], "scikit-learn": ["sklearn"],
  tensorflow: ["tf2"], pytorch: ["torch"], keras: [], "machine learning": ["ml"], "deep learning": [], nlp: ["natural language processing"],
  "computer vision": [], llm: ["llms", "large language models"], rag: ["retrieval augmented generation", "retrieval-augmented generation"], "prompt engineering": [], mlops: [], "data science": [],
  statistics: ["statistical modeling", "statistical modelling", "probability"], "a/b testing": ["ab testing", "a/b tests", "a/b test", "ab tests", "split testing", "experimentation"], tableau: [], "power bi": ["powerbi"], looker: [], excel: [],
  aws: ["amazon web services"], gcp: ["google cloud"], azure: [], docker: [], kubernetes: ["k8s"], terraform: [], ansible: [], helm: [],
  "ci/cd": ["cicd", "continuous integration"], jenkins: [], "github actions": [], gitlab: [], git: [], linux: [], nginx: [], serverless: [],
  lambda: [], microservices: ["microservice"], "distributed systems": [], "system design": [], prometheus: [], grafana: [], datadog: [],
  observability: [], sre: ["site reliability"], devops: [], security: ["cybersecurity"], oauth: [], networking: [],
  ios: [], android: [], "mobile development": [], unity: [], "unreal engine": [], "embedded systems": ["embedded"], fpga: [], verilog: [],
  "product management": [], agile: ["scrum"], jira: [], seo: [], "technical writing": [], salesforce: [], sap: [], hubspot: [],
  "user research": [], "ux design": ["ux"], "ui design": [], "product design": [], prototyping: [], blockchain: [], "web3": [],
  // ML / data stack
  xgboost: [], lightgbm: [], catboost: [], mlflow: [], kubeflow: [], "vertex ai": [], sagemaker: ["amazon sagemaker"], "azure ml": ["azure machine learning"],
  dask: [], polars: [], jupyter: ["jupyter notebooks"], matplotlib: [], seaborn: [], plotly: [], scipy: [], statsmodels: [],
  "hugging face": ["huggingface", "hugging face transformers"], langchain: [], llamaindex: [], openai: ["openai api"], onnx: [], triton: [], "tensorrt": [], jax: [],
  "feature store": ["feature stores", "feast", "tecton"], "feature engineering": [], "model deployment": ["model serving", "model inference", "serving models"],
  "model monitoring": ["drift detection", "data drift", "model drift"], "hyperparameter tuning": ["hyperparameter optimization", "optuna"],
  "causal inference": ["causal modeling", "uplift modeling"], "hypothesis testing": ["statistical testing", "significance testing"],
  "time series": ["time-series", "forecasting"], "recommender systems": ["recommendation systems", "recommendation engines", "recommender system", "recommendations engine"],
  "imbalanced classification": ["class imbalance", "imbalanced data", "imbalanced datasets", "imbalanced classes", "smote"],
  "reinforcement learning": [], "generative ai": ["genai", "gen ai"], "fine-tuning": ["fine tuning", "finetuning", "lora", "peft"],
  "vector databases": ["vector database", "vector db", "vector store", "vector stores", "pinecone", "weaviate", "milvus", "qdrant", "chromadb", "pgvector", "faiss"],
  transformers: ["transformer models"], opencv: [], spacy: [], nltk: [], "bayesian statistics": ["bayesian"],
  "dvc": [], "weights & biases": ["wandb"], "ml system design": ["ml systems design", "machine learning system design"], flink: [], hive: [], presto: ["trino"],
  "delta lake": [], "data warehousing": ["data warehouse"], regression: ["linear regression", "logistic regression", "regression analysis"],
  "window functions": ["window function"], cte: ["ctes", "common table expressions", "common table expression"], "data structures": ["data structures and algorithms", "dsa", "algorithms"], "model evaluation": [],
  testing: ["unit testing", "test automation", "tdd", "test coverage", "jest", "playwright", "cypress", "pytest"], "performance optimization": ["web performance", "performance"], "state management": ["redux", "zustand", "mobx", "recoil"],
};
const CASED: Record<string, RegExp> = { go: /(?<![\p{L}\p{N}])(?:Go|Golang|golang)(?![\p{L}\p{N}+#])/u, r: /(?<![\p{L}\p{N}])R(?![\p{L}\p{N}+#&])/u, c: /(?<![\p{L}\p{N}#+])C(?![\p{L}\p{N}+#])/u };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const edge = (alts: string[]) => new RegExp(`(?<![\\p{L}\\p{N}+#.])(?:${alts.map(esc).join("|")})(?![\\p{L}\\p{N}+#]|\\.[\\p{L}])`, "iu");
const PATTERNS: [string, RegExp][] = [
  ...Object.entries(LEXICON).map(([k, alts]): [string, RegExp] => [k, edge([k, ...alts])]),
  ...Object.entries(CASED),
];
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Lexicon skills a text names (canonical names). */
export function lexiconSkills(text: string): Set<string> {
  return new Set(PATTERNS.filter(([, re]) => re.test(text)).map(([k]) => k));
}

/** Canonical name of a resume skill ("React.js" → "react"), or the skill itself lowercased. */
export const canonSkill = (s: string) => PATTERNS.find(([, re]) => re.test(s) && s.replace(re, "").trim().length <= 1)?.[0] ?? norm(s);

const NICE = /nice to have|nice-to-have|good to have|bonus|\bplus\b|preferred|desirable|ideally|not required|optional/i;
const REQUIRED = /requirement|qualification|must have|must-have|what you(?:'ll)? (?:need|bring)|you have|you bring|responsibilit|about you|skills/i;

/** Written like a tool name: an acronym (AWS), inner capitals (gRPC, iOS) or CamelCase (GraphQL); not "APIs". */
const NAMED = /^(?:[A-Z][A-Z0-9]+|[a-z]+[A-Z][\p{L}\p{N}]*|[A-Z][a-z]+[A-Z][\p{L}\p{N}]*)$/u;

export type SkillTerm = { term: string; weight: number; lexicon: boolean };

/**
 * Skill terms a listing asks for, weighted: 1 per term, 0.5 when only mentioned in nice-to-have lines/sections, x1.5
 * when in the title (first line). Terms: lexicon skills, the resume's own skills, and capitalized tool names
 * (acronyms / inner capitals such as AWS, gRPC) the resume also mentions. Company names are ignored.
 */
export function listingSkills(text: string, company: string, resumeSkills: string[] = [], resumeLower = ""): SkillTerm[] {
  const lines = text.split("\n");
  const extra = resumeSkills.map(canonSkill).filter((s) => s.length >= 2 && !LEXICON[s] && !CASED[s]).map((s): [string, RegExp] => [s, edge([s])]);
  const named = skillTerms(text, keywords(text, 40, 0))
    .filter((k) => !k.includes(" ") && NAMED.test(text.match(edge([k]))?.[0] ?? ""))
    .filter((k) => resumeLower.includes(` ${k} `))
    .map((k): [string, RegExp] => [k, edge([k])]);
  const weights = new Map<string, number>();
  const lexicon = new Set<string>();
  let section: "required" | "nice" = "required";
  const terms = [...PATTERNS, ...extra, ...named];
  lines.forEach((line, i) => {
    // A short header line ("Nice to have:", "Requirements") switches the section; so does a line that opens with a nice
    // marker ("Nice to have: Spark, Git"). Otherwise "X is a plus" marks only its own clause: "Tableau or Power BI;
    // Looker is a plus" keeps Tableau and Power BI required.
    const leadNice = NICE.test(line.split(":")[0]) && line.includes(":");
    if (line.length <= 60 && NICE.test(line)) section = "nice";
    else if (line.length <= 60 && REQUIRED.test(line)) section = "required";
    for (const clause of leadNice ? [line] : line.split(/;|\.\s/)) {
      const w = i === 0 ? 1.5 : section === "nice" || leadNice || NICE.test(clause) ? 0.5 : 1;
      for (const [term, re] of terms) {
        if (!re.test(clause) || (company && re.test(company))) continue;
        if (term in LEXICON || term in CASED) lexicon.add(term);
        weights.set(term, Math.max(weights.get(term) ?? 0, w));
      }
    }
  });
  // A bare term already inside a more specific match says nothing more ("testing" next to "a/b testing").
  for (const t of [...weights.keys()]) if ([...weights.keys()].some((o) => o !== t && o.endsWith(` ${t}`))) weights.delete(t);
  return [...weights].map(([term, weight]) => ({ term, weight, lexicon: lexicon.has(term) })).sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
}

/** The matcher for a term: its lexicon pattern, else the term on word edges. */
export const termPattern = (term: string): RegExp => PATTERNS.find(([k]) => k === term)?.[1] ?? edge([term]);

/** Does the resume show this skill? */
export function resumeHas(resume: Resume, term: string, resumeSkills = new Set(resume.skills.map(canonSkill)), text = resumeText(resume)): boolean {
  if (resumeSkills.has(term)) return true;
  return termPattern(term).test(text);
}
