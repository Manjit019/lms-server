import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { AppError, BadRequestError, ConflictError } from '../../shared/errors/app-error.js';
import { evaluateCourseGoal } from './goals.calc.js';
import { localDay, shiftDay } from './learning.days.js';
import { weeklyProgress } from './learning.weekly.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

const MAX_DAYS_AHEAD = 730;
const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);

const isValidISODate = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;

  const parsed = new Date(`${day}T00:00:00.000Z`);

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};

const percentOf = (done: number, target: number | null) =>
  target === null ? null : Math.min(100, Math.round((done * 100) / target));

export function createGoalsService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function timezoneOf(db: Db, userId: string) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { timezone: true } });
    return user?.timezone ?? 'UTC';
  }

  async function weeklyView(db: Db, ctx: Ctx, timezone: string) {
    const goal = await db.weeklyGoal.findUnique({
      where: { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } },
    });
    if (!goal || (goal.minutesTarget === null && goal.lessonsTarget === null)) return null;

    const week = await weeklyProgress(db, ctx.userId, timezone);
    const { minutes, lessons } = week.thisWeek;
    const achieved =
      (goal.minutesTarget === null || minutes >= goal.minutesTarget) &&
      (goal.lessonsTarget === null || lessons >= goal.lessonsTarget);

    // Days left in the week after today (Sunday is the last day)
    const lastDay = shiftDay(week.weekStart, 6);
    const daysLeft = Math.round(
      (toDate(lastDay).getTime() - toDate(week.today).getTime()) / 86_400_000,
    );

    return {
      minutesTarget: goal.minutesTarget,
      lessonsTarget: goal.lessonsTarget,
      minutes,
      lessons,
      minutesPercent: percentOf(minutes, goal.minutesTarget),
      lessonsPercent: percentOf(lessons, goal.lessonsTarget),
      achieved,
      weekStart: week.weekStart,
      daysLeft,
    };
  }

  async function courseGoalViews(db: Db, ctx: Ctx, timezone: string) {
    const goals = await db.courseGoal.findMany({
      where: { userId: ctx.userId },
      include: { enrollment: { select: { status: true } } },
      orderBy: { dueDate: 'asc' },
    });
    if (goals.length === 0) return [];

    const courseIds = goals.map((g) => g.courseId);
    const courses = await db.course.findMany({
      where: { id: { in: courseIds } },
      select: { id: true, title: true, slug: true },
    });
    const totals = await db.lesson.groupBy({
      by: ['courseId'],
      where: { courseId: { in: courseIds } },
      _count: { _all: true },
    });
    const done = await db.lessonProgress.groupBy({
      by: ['courseId'],
      where: { userId: ctx.userId, courseId: { in: courseIds } },
      _count: { _all: true },
    });
    const courseById = new Map(courses.map((c) => [c.id, c]));
    const totalOf = new Map(totals.map((t) => [t.courseId, t._count._all]));
    const doneOf = new Map(done.map((d) => [d.courseId, d._count._all]));
    const today = localDay(timezone);

    return goals.flatMap((goal) => {
      const course = courseById.get(goal.courseId);
      if (!course) return [];
      const result = evaluateCourseGoal({
        today,
        startDay: toDay(goal.startDay),
        dueDate: toDay(goal.dueDate),
        baselinePercent: goal.baselinePercent,
        completed: doneOf.get(goal.courseId) ?? 0,
        total: totalOf.get(goal.courseId) ?? 0,
        enrollmentCompleted: goal.enrollment.status === 'COMPLETED',
      });
      return [
        {
          courseId: course.id,
          courseTitle: course.title,
          courseSlug: course.slug,
          dueDate: toDay(goal.dueDate),
          ...result,
        },
      ];
    });
  }

  async function getGoals(db: Db, ctx: Ctx) {
    const timezone = await timezoneOf(db, ctx.userId);
    return {
      weekly: await weeklyView(db, ctx, timezone),
      courses: await courseGoalViews(db, ctx, timezone),
    };
  }

  return {
    getGoals: (ctx: Ctx) => run(ctx, (db) => getGoals(db, ctx)),

    setWeekly(ctx: Ctx, input: { minutes?: number | null; lessons?: number | null }) {
      return run(ctx, async (db) => {
        const key = { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } };
        const existing = await db.weeklyGoal.findUnique({ where: key });
        const minutesTarget =
          input.minutes !== undefined ? input.minutes : (existing?.minutesTarget ?? null);
        const lessonsTarget =
          input.lessons !== undefined ? input.lessons : (existing?.lessonsTarget ?? null);

        if (minutesTarget === null && lessonsTarget === null) {
          await db.weeklyGoal.deleteMany({ where: { orgId: ctx.orgId, userId: ctx.userId } });
        } else {
          await db.weeklyGoal.upsert({
            where: key,
            create: { orgId: ctx.orgId, userId: ctx.userId, minutesTarget, lessonsTarget },
            update: { minutesTarget, lessonsTarget },
          });
        }
        return getGoals(db, ctx);
      });
    },

    setCourseGoal(ctx: Ctx, courseId: string, dueDate: string) {
      return run(ctx, async (db) => {
        const timezone = await timezoneOf(db, ctx.userId);
        const today = localDay(timezone);
        if (!isValidISODate(dueDate)) {
          throw new BadRequestError('Invalid due date');
        }
        if (dueDate < today) throw new BadRequestError('The due date cannot be in the past');
        if (dueDate > shiftDay(today, MAX_DAYS_AHEAD)) {
          throw new BadRequestError('Pick a due date within the next two years');
        }

        const enrollment = await db.enrollment.findFirst({
          where: { courseId, userId: ctx.userId },
        });
        if (!enrollment || enrollment.status === 'DROPPED') {
          throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to set a goal for it');
        }
        if (enrollment.status === 'COMPLETED') {
          throw new ConflictError('You have already completed this course');
        }

        // The plan starts from where the learner is today
        const total = await db.lesson.count({ where: { courseId } });
        const completed = await db.lessonProgress.count({
          where: { courseId, userId: ctx.userId },
        });
        const data = {
          dueDate: toDate(dueDate),
          startDay: toDate(today),
          baselinePercent: total > 0 ? Math.round((completed * 100) / total) : 0,
          remindedAt: null,
        };

        await db.courseGoal.upsert({
          where: { courseId_userId: { courseId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, courseId, userId: ctx.userId, ...data },
          update: data,
        });
        return getGoals(db, ctx);
      });
    },

    removeCourseGoal(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await db.courseGoal.deleteMany({ where: { courseId, userId: ctx.userId } });
      });
    },
  };
}
