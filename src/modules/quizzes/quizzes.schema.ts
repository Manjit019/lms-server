import { z } from "zod";
import { lessonParamsSchema } from "../curriculum/curriculum.schema.js";

export const questionParamsSchema = lessonParamsSchema.extend({
  questionId: z.string().uuid(),
});
export const attemptParamsSchema = lessonParamsSchema.extend({
  attemptId: z.string().uuid(),
});

const passingPercent = z.number().int().min(1).max(100);
const maxAttempts = z.number().int().min(1).max(100);
const timeLimitMinutes = z.number().int().min(1).max(600);

export const createQuizBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  passingPercent: passingPercent.default(70),
  maxAttempts: maxAttempts.nullable().optional(),
  timeLimitMinutes: timeLimitMinutes.nullable().optional(),
});

export const updateQuizBodySchema = z
  .object({
    passingPercent,
    maxAttempts: maxAttempts.nullable(),
    timeLimitMinutes: timeLimitMinutes.nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Provide at least one field");

const baseQuestion = {
  prompt: z.string().trim().min(1).max(2000),
  explanation: z.string().trim().max(2000).optional(),
  points: z.number().int().min(1).max(100).default(1),
};
const option = z.object({
  text: z.string().trim().min(1).max(500),
  isCorrect: z.boolean(),
});
const options = z.array(option).min(2).max(10);

// How many correct options each type needs is checked in the service
export const questionBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SINGLE_CHOICE"), ...baseQuestion, options }),
  z.object({ type: z.literal("MULTIPLE_CHOICE"), ...baseQuestion, options }),
  z.object({
    type: z.literal("SHORT_ANSWER"),
    ...baseQuestion,
    acceptedAnswers: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  }),
]);
export type QuestionInput = z.infer<typeof questionBodySchema>;

export const submitBodySchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: z.string().uuid(),
        optionIds: z.array(z.string().uuid()).max(20).optional(),
        text: z.string().max(1000).optional(),
      }),
    )
    .max(200),
});

const questionType = z.enum([
  "SINGLE_CHOICE",
  "MULTIPLE_CHOICE",
  "SHORT_ANSWER",
]);

// What staff see: includes the answers
export const staffQuizSchema = z.object({
  id: z.string().uuid(),
  lessonId: z.string().uuid(),
  passingPercent: z.number(),
  maxAttempts: z.number().nullable(),
  timeLimitMinutes: z.number().nullable(),
  questions: z.array(
    z.object({
      id: z.string().uuid(),
      type: questionType,
      prompt: z.string(),
      explanation: z.string().nullable(),
      points: z.number(),
      position: z.number(),
      acceptedAnswers: z.array(z.string()),
      options: z.array(
        z.object({
          id: z.string().uuid(),
          text: z.string(),
          isCorrect: z.boolean(),
        }),
      ),
    }),
  ),
});
export const staffQuestionSchema = staffQuizSchema.shape.questions.element;

// What learners see: no answers
export const attemptStartSchema = z.object({
  attemptId: z.string().uuid(),
  attemptNumber: z.number(),
  startedAt: z.string(),
  expiresAt: z.string().nullable(),
  maxAttempts: z.number().nullable(),
  questions: z.array(
    z.object({
      id: z.string().uuid(),
      type: questionType,
      prompt: z.string(),
      points: z.number(),
      options: z.array(z.object({ id: z.string().uuid(), text: z.string() })),
    }),
  ),
});

export const attemptSummarySchema = z.object({
  attemptId: z.string().uuid(),
  attemptNumber: z.number(),
  status: z.enum(["IN_PROGRESS", "SUBMITTED"]),
  startedAt: z.string(),
  submittedAt: z.string().nullable(),
  scorePoints: z.number().nullable(),
  maxPoints: z.number().nullable(),
  scorePercent: z.number().nullable(),
  passed: z.boolean().nullable(),
  timedOut: z.boolean(),
});

export const attemptResultSchema = attemptSummarySchema.extend({
  results: z.array(
    z.object({
      questionId: z.string().uuid(),
      correct: z.boolean(),
      pointsAwarded: z.number(),
      explanation: z.string().nullable(),
    }),
  ),
});
