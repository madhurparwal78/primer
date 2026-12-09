import { describe, expect, it } from "vitest";
import { groundedQuiz, quizProblems } from "@/lib/rag";
import { genPrompt } from "@/lib/question-gen";
import { enrichPrompt } from "@/lib/research/pipeline";

const src = "Logistic regression, decision trees and support vector machines are supervised learning algorithms. " +
  "Regularization such as L2 penalises large weights to reduce overfitting.";

describe("MCQ quality gate", () => {
  it("rejects 'Which supervised learning algorithms are mentioned?' with three correct options", () => {
    const quiz = { question: "Which supervised learning algorithms are mentioned?", choices: ["Logistic regression", "Decision trees", "Support vector machines", "K-means"], answerIndex: 0 };
    expect(quizProblems(quiz)).toEqual(expect.arrayContaining(["refers to the source text", "asks for several answers"]));
    expect(groundedQuiz(quiz, src)).toBeNull();
  });
  it("rejects questions that refer to the text", () => {
    for (const question of ["According to the text, what reduces overfitting?", "What does the article say about L2?", "Which technique is described in this passage?"]) {
      expect(groundedQuiz({ question, choices: ["L2 regularization", "Dropout", "Bagging"], answerIndex: 0 }, src)).toBeNull();
    }
  });
  it("rejects meta distractors like 'The dataset's name'", () => {
    const quiz = { question: "What penalises large weights?", choices: ["L2 regularization", "The dataset's name", "None of the above"], answerIndex: 0 };
    expect(quizProblems(quiz)).toContain("meta distractor");
    expect(groundedQuiz(quiz, src)).toBeNull();
  });
  it("rejects overlapping choices and mismatched distractor types", () => {
    expect(quizProblems({ question: "Which penalty shrinks weights?", choices: ["L2", "L2 regularization", "Dropout"], answerIndex: 1 })).toContain("overlapping choices");
    expect(quizProblems({ question: "Which penalty shrinks weights?", choices: ["L2", "Because the model memorises noise in the training data when it is too flexible", "L0"], answerIndex: 0 }))
      .toContain("distractor of a different type");
  });
  it("keeps a self-contained interview-style question with same-type distractors", () => {
    const quiz = { question: "Your model overfits a small dataset. Which change most directly penalises large weights?", choices: ["L2 regularization", "Increasing the learning rate", "Adding more features", "Removing the bias term"], answerIndex: 0, explanation: "L2 adds a weight penalty." };
    expect(quizProblems(quiz)).toEqual([]);
    expect(groundedQuiz(quiz, src)?.question).toBe(quiz.question);
  });
  it("prompts carry the rules", () => {
    expect(genPrompt([{ id: "x", title: "t", text: "x" }])).toMatch(/exactly ONE correct choice/);
    expect(enrichPrompt({ title: "ML", level: "beginner" }, [{ name: "Basics" }], [{ title: "t", text: "x" }])).toMatch(/never refers to the text/);
  });
});
