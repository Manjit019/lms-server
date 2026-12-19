import type { QuestionType } from "../../generated/prisma/client.js";

export type GradableQuestion = {
  id: string;
  type: QuestionType;
  points: number;
  explanation: string | null;
  acceptedAnswers: string[];
  options: { id: string; isCorrect: boolean }[];
};

export type SubmittedAnswer = {
  questionId: string;
  optionIds?: string[];
  text?: string;
};

const normalize = (text: string) =>
  text.trim().toLowerCase().replace(/\s+/g, " ");

export function gradeQuestion(
  question: GradableQuestion,
  answer?: SubmittedAnswer,
): boolean {
  if (!answer) return false;

  if (question.type === "SHORT_ANSWER") {
    const given = normalize(answer.text ?? "");
    return (
      given !== "" &&
      question.acceptedAnswers.some((a) => normalize(a) === given)
    );
  }

  const selected = new Set(answer.optionIds ?? []);
  const correct = new Set(
    question.options.filter((o) => o.isCorrect).map((o) => o.id),
  );
  if (question.type === "SINGLE_CHOICE" && selected.size !== 1) return false;
  return (
    selected.size === correct.size &&
    [...selected].every((id) => correct.has(id))
  );
}

export function gradeQuiz(
  questions: GradableQuestion[],
  answers: SubmittedAnswer[],
) {
  const byQuestion = new Map(answers.map((a) => [a.questionId, a]));
  let points = 0;
  let max = 0;

  const results = questions.map((q) => {
    const correct = gradeQuestion(q, byQuestion.get(q.id));
    max += q.points;
    if (correct) points += q.points;
    return {
      questionId: q.id,
      correct,
      pointsAwarded: correct ? q.points : 0,
      explanation: q.explanation,
    };
  });

  return { points, max, results };
}
