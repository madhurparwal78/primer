import { describe, expect, it } from "vitest";
import { cleanSourceText, gateCard, goalWideStems, isChromeSentence, toolNamed, topicFits } from "@/lib/rag";
import { isStub, said } from "@/lib/feed";

// Real-user QA, goal "Machine learning for interviews".
const neural = { name: "Neural networks", phrases: ["neural network interview questions", "backpropagation explained"] };
const trees = { name: "Trees and ensembles", phrases: ["decision trees random forest", "gradient boosting interview questions"] };
const unsup = { name: "Unsupervised learning", phrases: ["clustering k-means", "unsupervised learning interview questions"] };
const sup = { name: "Supervised learning", phrases: ["classification regression", "supervised learning interview questions"] };
const ml = [neural, trees, unsup, sup];

describe("topicFits (per-topic relevance gate)", () => {
  it("rejects 'Node.js Interview Questions' under Neural networks (generic words never match)", () => {
    expect(topicFits(neural, "Top 50 Node.js interview questions and answers about the event loop, npm and Express.", "Node.js Interview Questions")).toBe(false);
  });
  it("accepts a real neural network article", () => {
    expect(topicFits(neural, "A neural network stacks layers of neurons; backpropagation computes gradients of the weights.", "Neural networks explained")).toBe(true);
  });
  it("rejects a data-structures 'Trees' lecture under 'Trees and ensembles'", () => {
    expect(topicFits(trees, "Binary search trees, inorder and preorder traversal, AVL and red-black trees, heaps.", "Trees")).toBe(false);
  });
  it("accepts a random forest article", () => {
    expect(topicFits(trees, "A random forest is an ensemble of decision trees trained with bagging; it reduces overfitting.", "Random forests")).toBe(true);
  });
  it("rejects supervised-learning examples under Unsupervised learning, accepts k-means", () => {
    expect(topicFits(unsup, "Examples of supervised learning: spam classification and house price regression with labelled data.", "Supervised learning examples")).toBe(false);
    expect(topicFits(unsup, "k-means is an unsupervised learning algorithm that clusters unlabelled points.", "K-means clustering")).toBe(true);
    expect(topicFits(sup, "Examples of supervised learning: spam classification with labelled data.", "Supervised learning examples")).toBe(true);
  });
  it("rejects an unrelated arXiv paper for every ML topic", () => {
    const paper = ["We simulate protein folding with molecular dynamics and analyse free-energy landscapes.", "Protein folding with molecular dynamics"] as const;
    for (const t of ml) expect(topicFits(t, ...paper)).toBe(false);
  });
  it("kernel: OS kernel rejected for an SVM topic", () => {
    const svm = { name: "Kernel methods", phrases: ["svm kernel trick"] };
    expect(topicFits(svm, "The Linux kernel schedules processes and loads kernel modules and drivers.", "Linux kernel internals")).toBe(false);
    expect(topicFits(svm, "The kernel trick lets an SVM separate classes in a higher-dimensional feature space.", "Kernel trick")).toBe(true);
  });
});

describe("navigation boilerplate", () => {
  const nav = "Start Here Courses ▼▲ Learn Java Collections ▼▲ Learn Spring ▼▲ Guides ▼▲ Java Interview Questions";
  it("Baeldung menu is chrome", () => {
    expect(isChromeSentence(nav)).toBe(true);
    expect(cleanSourceText(nav)).toBe("");
  });
  it("gateCard drops a card whose summary is only site navigation", () => {
    expect(gateCard({ summary: nav, about: null, learn: null, keyPoints: [], flow: null }, "Java interview questions")).toBeNull();
  });
  it("keeps real sentences", () => {
    expect(isChromeSentence("A decision tree splits the data on the feature with the highest information gain.")).toBe(false);
  });
});

describe("isStub", () => {
  it("a curated list entry with nothing to learn is a stub", () => {
    expect(isStub({ title: "Awesome Machine Learning", summary: "Curated list: …", about: null, learn: null, keyPoints: [] })).toBe(true);
    expect(isStub({ title: "Awesome Machine Learning", summary: "", about: null, learn: null, keyPoints: [] })).toBe(true);
  });
  it("cards with learning content are not", () => {
    expect(isStub({ title: "Awesome ML", summary: "", about: "A list of ML libraries by language", learn: null, keyPoints: [] })).toBe(false);
    expect(isStub({ title: "K-means", summary: "k-means groups points around the nearest of k centroids.", about: null, learn: null, keyPoints: [] })).toBe(false);
  });
});

// Real QA (Dec 2026), goal "Prepare for: Python Developer - Web Application Development": its feed showed tool repos and
// list filler under the wrong topics.
describe("job-goal feed relevance", () => {
  const plan = [
    { name: "Python and object-oriented programming", phrases: ["python oop", "python classes objects"] },
    { name: "Data structures and algorithms", phrases: ["python data structures", "algorithms in python"] },
    { name: "Databases and data analytics", phrases: ["python databases sql", "python data analytics"] },
    { name: "Web applications and APIs", phrases: ["python web frameworks", "python rest api"] },
  ];
  const [oop, dsa, db, web] = plan;
  const wide = goalWideStems(plan);

  it("a word in every topic's phrases (python) is goal-wide and no evidence for any one topic", () => {
    expect(wide.has("python")).toBe(true);
    expect(topicFits(db, "Python library for building web applications and interactive dashboards.", "Taipy", wide)).toBe(false);
    expect(topicFits(dsa, "A Python data ingestion and ETL project.", "dlt", wide)).toBe(false);
    expect(topicFits(dsa, "Python for data science: notebooks, pandas and plotting.", "Python for Data Science", wide)).toBe(false);
  });

  it("an item has to carry the topic's own concept words; half of a multi-word concept is enough", () => {
    expect(topicFits(dsa, "A Python module for learning all major algorithms.", "Pygorithm", wide)).toBe(true);
    expect(topicFits(db, "MySQL driver; connect to a database and run SQL queries from Python.", "MySQL Connector/Python", wide)).toBe(true);
    expect(topicFits(oop, "Classes, objects, inheritance and polymorphism.", "Python OOP: Object Oriented Programming", wide)).toBe(true);
    expect(topicFits(web, "Build a REST API with routing, validation and auth.", "Implementing a RESTful Web API", wide)).toBe(true);
    const k8s = { name: "Docker and Kubernetes deployment", phrases: ["kubernetes deployment tutorial"] };
    expect(topicFits(k8s, "Pods, services and controllers explained.", "Kubernetes Core Concepts")).toBe(true);
    const coding = { name: "Python coding interview", phrases: ["python coding interview questions"] };
    expect(topicFits(coding, "Common Python questions with answers.", "Python Interview Questions")).toBe(true);
  });

  it("tool-directory entries only when the goal names the tool", () => {
    const goal = "Prepare for: Python Developer\nWe use FastAPI and PostgreSQL.";
    expect(toolNamed("github:vinta/awesome-python", "fastapi", goal)).toBe(true);
    expect(toolNamed("github:vinta/awesome-python", "textual", goal)).toBe(false);
    expect(toolNamed("github:ripienaar/free-for-dev", "cloud-init", goal)).toBe(false);
    expect(toolNamed("github:EbookFoundation/free-programming-books", "Python from Scratch", goal)).toBe(true); // a lesson list
    // A product blurb marks a tool from any list; a lesson's blurb doesn't.
    expect(toolNamed("github:PavelGrigoryevDS/awesome-data-analysis", "cuDF", goal, "Explore cuDF as a data analysis tool.")).toBe(false);
    expect(toolNamed("github:PavelGrigoryevDS/awesome-data-analysis", "Evidence", goal, "A BI tool for building dashboards in SQL and markdown.")).toBe(false);
    expect(toolNamed("github:vinta/awesome-python", "pandas", "Analyst: SQL and pandas", "A library providing high-performance data structures.")).toBe(true);
    expect(toolNamed("github:PavelGrigoryevDS/awesome-data-analysis", "Python For Data Analysis", goal, "An introduction to data science using Python and pandas, with notebooks.")).toBe(true);
  });

  it("list filler and site chrome are not content; a generic heading is not a card", () => {
    expect(isStub({ type: "resource", title: "Overview", summary: "An overview in a section with additional subject details for this course.", about: null, learn: null, keyPoints: [] })).toBe(true);
    expect(isStub({ type: "resource", title: "securitymonkey", summary: "", about: "A resource listed under systems and services in the cloud section.", learn: null, keyPoints: [] })).toBe(true);
    expect(isStub({ type: "article", title: "Kubernetes Networking", summary: "Skip to the main content.", about: "Start Here Courses ▼▲) Learn", learn: null, keyPoints: [] })).toBe(true);
    // Real material keeps its card; its filler one-liner gives way to the summary.
    expect(isStub({ type: "resource", title: "DevOps Exercises", summary: "Linux, Jenkins, AWS, SRE, Prometheus, Docker, Python, Ansible, Git, Kubernetes, Terraform and SQL exercises.", about: "DevOps exercises listed under cloud infrastructure resources.", learn: null, keyPoints: [] })).toBe(false);
    expect(said("DevOps exercises listed under cloud infrastructure resources.")).toBeNull();
    expect(said("Practical questions, diagrams and solutions for architecture interviews.")).not.toBeNull();
  });
});
