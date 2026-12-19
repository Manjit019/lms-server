import { describe, expect, it } from "vitest";
import {
  gradeQuestion,
  gradeQuiz,
  type GradableQuestion,
} from "../modules/quizzes/quizzes.grading.js";

const choice = (
  type: "SINGLE_CHOICE" | "MULTIPLE_CHOICE",
  correctIds: string[],
  allIds: string[],
): GradableQuestion => ({
  id: "q",
  type,
  points: 2,
  explanation: null,
  acceptedAnswers: [],
  options: allIds.map((id) => ({ id, isCorrect: correctIds.includes(id) })),
});

describe("quiz grading", () => {
  it("grades single choice", () => {
    const q = choice("SINGLE_CHOICE", ["a"], ["a", "b"]);
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["a"] })).toBe(true);
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["b"] })).toBe(false);
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["a", "b"] })).toBe(
      false,
    );
    expect(gradeQuestion(q, { questionId: "q", optionIds: [] })).toBe(false);
  });

  it("grades multiple choice as all-or-nothing", () => {
    const q = choice("MULTIPLE_CHOICE", ["a", "b"], ["a", "b", "c"]);
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["b", "a"] })).toBe(
      true,
    );
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["a"] })).toBe(false);
    expect(
      gradeQuestion(q, { questionId: "q", optionIds: ["a", "b", "c"] }),
    ).toBe(false);
  });

  it("ignores unknown option ids", () => {
    const q = choice("SINGLE_CHOICE", ["a"], ["a", "b"]);
    expect(gradeQuestion(q, { questionId: "q", optionIds: ["zzz"] })).toBe(
      false,
    );
  });

  it("matches short answers ignoring case and extra spaces", () => {
    const q: GradableQuestion = {
      id: "q",
      type: "SHORT_ANSWER",
      points: 1,
      explanation: null,
      options: [],
      acceptedAnswers: ["New York", "NYC"],
    };
    expect(gradeQuestion(q, { questionId: "q", text: "  new   york " })).toBe(
      true,
    );
    expect(gradeQuestion(q, { questionId: "q", text: "nyc" })).toBe(true);
    expect(gradeQuestion(q, { questionId: "q", text: "boston" })).toBe(false);
    expect(gradeQuestion(q, { questionId: "q", text: "" })).toBe(false);
  });

  it("treats unanswered questions as wrong and totals points", () => {
    const q1 = { ...choice("SINGLE_CHOICE", ["a"], ["a", "b"]), id: "q1" };
    const q2 = { ...choice("SINGLE_CHOICE", ["a"], ["a", "b"]), id: "q2" };
    const graded = gradeQuiz(
      [q1, q2],
      [{ questionId: "q1", optionIds: ["a"] }],
    );
    expect(graded.points).toBe(2);
    expect(graded.max).toBe(4);
    expect(graded.results.map((r) => r.correct)).toEqual([true, false]);
  });
});
