import { describe, expect, it } from "vitest";
import { cleanSourceText, gateCard, isChromeSentence, topicFits } from "@/lib/rag";
import { isStub } from "@/lib/feed";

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
