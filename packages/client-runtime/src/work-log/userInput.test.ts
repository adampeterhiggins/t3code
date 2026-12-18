import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";
import { describe, expect, it } from "vite-plus/test";

import { getQuestionAnswerHistory, getQuestionAnswerRows } from "./userInput.js";
it("pairs multiple questions with their own answers by ID", () => {
  expect(
    getQuestionAnswerRows({
      requestId: "request",
      questionTextById: { computer: "Which computer?", accounts: "Which accounts?" },
      answers: { accounts: ["Claude", "Codex"], computer: ["This Mac"] },
      attachmentsByQuestionId: {},
    }),
  ).toEqual([
    { id: "computer", question: "Which computer?", answer: "This Mac" },
    { id: "accounts", question: "Which accounts?", answer: "Claude, Codex" },
  ]);
});

// agy's ask_question submits 1-based option values that differ from the labels shown.
const numberedQuestion = {
  id: "q1",
  header: "Question 1",
  question: "What should happen next?",
  options: [
    { label: "Add focused tests", description: "Add focused tests", value: "1" },
    { label: "Refactor the module", description: "Refactor the module", value: "2" },
  ],
};

describe("answers to questions whose option values differ from their labels", () => {
  it("shows the picked option labels, not the submitted values", () => {
    expect(getQuestionAnswerText("1", numberedQuestion)).toBe("Add focused tests");
    expect(getQuestionAnswerText(["1", "2"], numberedQuestion)).toBe(
      "Add focused tests, Refactor the module",
    );
    expect(
      getQuestionAnswerHistory(
        {
          requestId: "request-1",
          answers: { q1: "1" },
          attachmentsByQuestionId: {},
          questionTextById: { q1: "What should happen next?" },
        },
        [numberedQuestion],
      ).preview,
    ).toBe("Add focused tests");
  });
});
