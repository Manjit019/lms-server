import type {
  OrgRole,
  PrismaClient,
  Question,
  QuestionOption,
  Quiz,
  QuizAttempt,
} from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import {
  AppError,
  BadRequestError,
  ConflictError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { completeLesson } from '../enrollments/enrollments.progress.js';
import { enrollmentsRepository } from '../enrollments/enrollments.repository.js';
import { recordEvent } from '../events/events.js';
import { gradeQuiz, type SubmittedAnswer } from './quizzes.grading.js';
import { quizzesRepository as repo } from './quizzes.repository.js';
import type { QuestionInput } from './quizzes.schema.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };
type QuestionRow = Question & { options: QuestionOption[] };

const GRACE_MS = 30_000; // allowance for network delay when a time limit is set

const toStaffQuestion = (q: QuestionRow) => ({
  id: q.id,
  type: q.type,
  prompt: q.prompt,
  explanation: q.explanation,
  points: q.points,
  position: q.position,
  acceptedAnswers: q.acceptedAnswers,
  options: q.options.map((o) => ({
    id: o.id,
    text: o.text,
    isCorrect: o.isCorrect,
  })),
});

const toStaffQuiz = (quiz: Quiz, questions: QuestionRow[]) => ({
  id: quiz.id,
  lessonId: quiz.lessonId,
  passingPercent: quiz.passingPercent,
  maxAttempts: quiz.maxAttempts,
  timeLimitMinutes: quiz.timeLimitMinutes,
  questions: questions.map(toStaffQuestion),
});

const toAttemptStart = (attempt: QuizAttempt, quiz: Quiz, questions: QuestionRow[]) => ({
  attemptId: attempt.id,
  attemptNumber: attempt.attemptNumber,
  startedAt: attempt.startedAt.toISOString(),
  expiresAt: attempt.expiresAt?.toISOString() ?? null,
  maxAttempts: quiz.maxAttempts,
  questions: questions.map((q) => ({
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    points: q.points,
    options: q.options.map((o) => ({ id: o.id, text: o.text })),
  })),
});

const toAttemptSummary = (a: QuizAttempt) => ({
  attemptId: a.id,
  attemptNumber: a.attemptNumber,
  status: a.status,
  startedAt: a.startedAt.toISOString(),
  submittedAt: a.submittedAt?.toISOString() ?? null,
  scorePoints: a.scorePoints,
  maxPoints: a.maxPoints,
  scorePercent: a.scorePercent,
  passed: a.passed,
  timedOut: a.timedOut,
});

type ResultRow = {
  questionId: string;
  correct: boolean;
  pointsAwarded: number;
  explanation: string | null;
};

const toResult = (a: QuizAttempt) => ({
  ...toAttemptSummary(a),
  results: (a.results ?? []) as ResultRow[],
});

const isExpired = (a: QuizAttempt) =>
  a.expiresAt !== null && Date.now() > a.expiresAt.getTime() + GRACE_MS;

const notEnrolled = () =>
  new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to take its quizzes');

function validateQuestion(input: QuestionInput) {
  if (input.type === 'SHORT_ANSWER') return;
  const correct = input.options.filter((o) => o.isCorrect).length;
  if (input.type === 'SINGLE_CHOICE' && correct !== 1) {
    throw new BadRequestError('A single-choice question needs exactly one correct option');
  }
  if (input.type === 'MULTIPLE_CHOICE' && correct < 1) {
    throw new BadRequestError('A multiple-choice question needs at least one correct option');
  }
}

async function requireQuiz(db: Db, courseId: string, lessonId: string) {
  const quiz = await repo.findByLesson(db, courseId, lessonId);
  if (!quiz) throw new NotFoundError('Quiz not found');
  return quiz;
}

// Serializes edits to the course so positions can't collide
async function lockForEdit(db: Db, courseId: string) {
  if (!(await curriculumRepository.lockCourse(db, courseId))) {
    throw new NotFoundError('Course not found');
  }
}

async function requireActiveEnrollment(db: Db, ctx: Ctx, courseId: string) {
  if (!(await enrollmentsRepository.lock(db, courseId, ctx.userId))) throw notEnrolled();
  const enrollment = await enrollmentsRepository.find(db, courseId, ctx.userId);
  if (!enrollment || enrollment.status === 'DROPPED') throw notEnrolled();
  return enrollment;
}

async function saveQuestionOptions(
  db: Db,
  ctx: Ctx,
  courseId: string,
  questionId: string,
  input: QuestionInput,
) {
  if (input.type === 'SHORT_ANSWER') return;
  await repo.createOptions(
    db,
    input.options.map((o, index) => ({
      orgId: ctx.orgId,
      courseId,
      questionId,
      text: o.text,
      isCorrect: o.isCorrect,
      position: index,
    })),
  );
}

const questionFields = (input: QuestionInput) => ({
  type: input.type,
  prompt: input.prompt,
  explanation: input.explanation ?? null,
  points: input.points,
  acceptedAnswers: input.type === 'SHORT_ANSWER' ? input.acceptedAnswers : [],
});

export function createQuizzesService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function finalize(
    db: Db,
    quiz: Quiz,
    attempt: QuizAttempt,
    questions: QuestionRow[],
    answers: SubmittedAnswer[],
    timedOut: boolean,
  ) {
    // A late submission is closed with no answers counted
    const graded = gradeQuiz(questions, timedOut ? [] : answers);
    const percent = graded.max > 0 ? Math.round((graded.points * 100) / graded.max) : 0;
    const passed = !timedOut && percent >= quiz.passingPercent;

    const updated = await repo.finalizeAttempt(db, attempt.id, {
      scorePoints: graded.points,
      maxPoints: graded.max,
      scorePercent: percent,
      passed,
      timedOut,
      answers,
      results: graded.results,
    });
    await recordEvent(db, 'quiz.attempt_submitted', {
      orgId: quiz.orgId,
      actorId: attempt.userId,
      payload: {
        courseId: quiz.courseId,
        lessonId: quiz.lessonId,
        userId: attempt.userId,
        attemptNumber: attempt.attemptNumber,
        scorePercent: percent,
        passed,
        timedOut,
      },
    });
    return { updated, passed };
  }

  return {
    //  Staff

    createQuiz(
      ctx: Ctx,
      courseId: string,
      sectionId: string,
      input: {
        title: string;
        passingPercent: number;
        maxAttempts?: number | null;
        timeLimitMinutes?: number | null;
      },
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await curriculumRepository.findSection(db, courseId, sectionId))) {
          throw new NotFoundError('Section not found');
        }
        const lesson = await curriculumRepository.createLesson(db, {
          orgId: ctx.orgId,
          courseId,
          sectionId,
          position: await curriculumRepository.nextLessonPosition(db, sectionId),
          title: input.title,
          type: 'QUIZ',
        });
        const quiz = await repo.createQuiz(db, {
          orgId: ctx.orgId,
          courseId,
          lessonId: lesson.id,
          passingPercent: input.passingPercent,
          maxAttempts: input.maxAttempts ?? null,
          timeLimitMinutes: input.timeLimitMinutes ?? null,
        });
        return toStaffQuiz(quiz, []);
      });
    },

    getForStaff(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        const quiz = await requireQuiz(db, courseId, lessonId);
        return toStaffQuiz(quiz, await repo.listQuestions(db, quiz.id));
      });
    },

    updateSettings(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      input: {
        passingPercent?: number;
        maxAttempts?: number | null;
        timeLimitMinutes?: number | null;
      },
    ) {
      return run(ctx, async (db) => {
        const quiz = await requireQuiz(db, courseId, lessonId);
        const updated = await repo.updateQuiz(db, quiz.id, input);
        return toStaffQuiz(updated, await repo.listQuestions(db, quiz.id));
      });
    },

    addQuestion(ctx: Ctx, courseId: string, lessonId: string, input: QuestionInput) {
      validateQuestion(input);
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const quiz = await requireQuiz(db, courseId, lessonId);

        const question = await repo.createQuestion(db, {
          ...questionFields(input),
          orgId: ctx.orgId,
          courseId,
          quizId: quiz.id,
          position: await repo.nextQuestionPosition(db, quiz.id),
        });
        await saveQuestionOptions(db, ctx, courseId, question.id, input);

        const saved = await repo.findQuestion(db, quiz.id, question.id);
        return toStaffQuestion(saved as QuestionRow);
      });
    },

    replaceQuestion(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      questionId: string,
      input: QuestionInput,
    ) {
      validateQuestion(input);
      return run(ctx, async (db) => {
        const quiz = await requireQuiz(db, courseId, lessonId);
        if (!(await repo.findQuestion(db, quiz.id, questionId))) {
          throw new NotFoundError('Question not found');
        }
        await repo.updateQuestion(db, questionId, questionFields(input));
        await repo.deleteOptions(db, questionId);
        await saveQuestionOptions(db, ctx, courseId, questionId, input);

        const saved = await repo.findQuestion(db, quiz.id, questionId);
        return toStaffQuestion(saved as QuestionRow);
      });
    },

    deleteQuestion(ctx: Ctx, courseId: string, lessonId: string, questionId: string) {
      return run(ctx, async (db) => {
        const quiz = await requireQuiz(db, courseId, lessonId);
        if (!(await repo.findQuestion(db, quiz.id, questionId))) {
          throw new NotFoundError('Question not found');
        }
        await repo.deleteQuestion(db, questionId);
      });
    },

    // Learners
    // Starts a new attempt, or resumes the one that's still open
    start(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const quiz = await requireQuiz(db, courseId, lessonId);
        await requireActiveEnrollment(db, ctx, courseId);

        const questions = await repo.listQuestions(db, quiz.id);
        if (questions.length === 0) throw new BadRequestError('This quiz has no questions yet');

        const open = await repo.findOpenAttempt(db, quiz.id, ctx.userId);
        if (open) {
          if (!isExpired(open)) {
            return {
              created: false,
              view: toAttemptStart(open, quiz, questions),
            };
          }
          await finalize(db, quiz, open, questions, [], true); // ran out of time
        }

        const used = await repo.countAttempts(db, quiz.id, ctx.userId);
        if (quiz.maxAttempts !== null && used >= quiz.maxAttempts) {
          throw new AppError(409, 'ATTEMPTS_EXHAUSTED', 'No attempts left for this quiz');
        }

        const attempt = await repo.createAttempt(db, {
          orgId: ctx.orgId,
          courseId,
          quizId: quiz.id,
          userId: ctx.userId,
          attemptNumber: used + 1,
          expiresAt: quiz.timeLimitMinutes
            ? new Date(Date.now() + quiz.timeLimitMinutes * 60_000)
            : null,
        });
        return {
          created: true,
          view: toAttemptStart(attempt, quiz, questions),
        };
      });
    },

    submit(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      attemptId: string,
      answers: SubmittedAnswer[],
    ) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const quiz = await requireQuiz(db, courseId, lessonId);
        const enrollment = await requireActiveEnrollment(db, ctx, courseId);

        const attempt = await repo.findAttempt(db, quiz.id, ctx.userId, attemptId);
        if (!attempt) throw new NotFoundError('Attempt not found');
        if (attempt.status === 'SUBMITTED') {
          throw new ConflictError('This attempt was already submitted');
        }

        const questions = await repo.listQuestions(db, quiz.id);
        const { updated, passed } = await finalize(
          db,
          quiz,
          attempt,
          questions,
          answers,
          isExpired(attempt),
        );

        // Passing the quiz completes its lesson, which feeds course progress
        if (passed) await completeLesson(db, enrollment, lessonId);
        return toResult(updated);
      });
    },

    myAttempts(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const quiz = await requireQuiz(db, courseId, lessonId);
        const attempts = await repo.listAttempts(db, quiz.id, ctx.userId);
        return attempts.map(toAttemptSummary);
      });
    },
  };
}
