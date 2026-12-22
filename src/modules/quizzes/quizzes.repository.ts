import type { Prisma, QuestionType } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db/tenant.js';

export const quizzesRepository = {
  findByLesson: (db: Db, courseId: string, lessonId: string) =>
    db.quiz.findFirst({ where: { courseId, lessonId } }),

  createQuiz: (
    db: Db,
    data: {
      orgId: string;
      courseId: string;
      lessonId: string;
      passingPercent: number;
      maxAttempts: number | null;
      timeLimitMinutes: number | null;
    },
  ) => db.quiz.create({ data }),

  updateQuiz: (
    db: Db,
    id: string,
    data: {
      passingPercent?: number;
      maxAttempts?: number | null;
      timeLimitMinutes?: number | null;
    },
  ) => db.quiz.update({ where: { id }, data }),

  listQuestions: (db: Db, quizId: string) =>
    db.question.findMany({
      where: { quizId },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: { options: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
    }),

  findQuestion: (db: Db, quizId: string, id: string) =>
    db.question.findFirst({
      where: { id, quizId },
      include: { options: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
    }),

  async nextQuestionPosition(db: Db, quizId: string) {
    const result = await db.question.aggregate({
      where: { quizId },
      _max: { position: true },
    });
    return (result._max.position ?? -1) + 1;
  },

  createQuestion: (
    db: Db,
    data: {
      orgId: string;
      courseId: string;
      quizId: string;
      type: QuestionType;
      prompt: string;
      explanation: string | null;
      points: number;
      position: number;
      acceptedAnswers: string[];
    },
  ) => db.question.create({ data }),

  updateQuestion: (
    db: Db,
    id: string,
    data: {
      type: QuestionType;
      prompt: string;
      explanation: string | null;
      points: number;
      acceptedAnswers: string[];
    },
  ) => db.question.update({ where: { id }, data }),

  deleteQuestion: (db: Db, id: string) => db.question.delete({ where: { id } }),

  createOptions: (
    db: Db,
    rows: {
      orgId: string;
      courseId: string;
      questionId: string;
      text: string;
      isCorrect: boolean;
      position: number;
    }[],
  ) => db.questionOption.createMany({ data: rows }),

  deleteOptions: (db: Db, questionId: string) =>
    db.questionOption.deleteMany({ where: { questionId } }),

  findOpenAttempt: (db: Db, quizId: string, userId: string) =>
    db.quizAttempt.findFirst({
      where: { quizId, userId, status: 'IN_PROGRESS' },
    }),

  countAttempts: (db: Db, quizId: string, userId: string) =>
    db.quizAttempt.count({ where: { quizId, userId } }),

  createAttempt: (
    db: Db,
    data: {
      orgId: string;
      courseId: string;
      quizId: string;
      userId: string;
      attemptNumber: number;
      expiresAt: Date | null;
    },
  ) => db.quizAttempt.create({ data }),

  findAttempt: (db: Db, quizId: string, userId: string, id: string) =>
    db.quizAttempt.findFirst({ where: { id, quizId, userId } }),

  listAttempts: (db: Db, quizId: string, userId: string) =>
    db.quizAttempt.findMany({
      where: { quizId, userId },
      orderBy: { attemptNumber: 'desc' },
    }),

  finalizeAttempt: (
    db: Db,
    id: string,
    data: {
      scorePoints: number;
      maxPoints: number;
      scorePercent: number;
      passed: boolean;
      timedOut: boolean;
      answers: unknown;
      results: unknown;
    },
  ) =>
    db.quizAttempt.update({
      where: { id },
      data: {
        status: 'SUBMITTED',
        submittedAt: new Date(),
        scorePoints: data.scorePoints,
        maxPoints: data.maxPoints,
        scorePercent: data.scorePercent,
        passed: data.passed,
        timedOut: data.timedOut,
        answers: data.answers as Prisma.InputJsonValue,
        results: data.results as Prisma.InputJsonValue,
      },
    }),
};
