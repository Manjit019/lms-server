import type { PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { requireCourseStaff, type Ctx } from '../certificates/certificates.core.js';
import {
  AT_RISK_DAYS,
  courseStats,
  courseTrend,
  groupMembersPage,
  groupSummary,
  learnerDetail,
  learnersPage,
  lessonFunnel,
  myQuizPerformance,
  orgCourseStats,
  orgOverview,
  progressDistribution,
  quizAnalytics,
  type LearnerFilter,
} from './analytics.queries.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function createAnalyticsService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  return {
    // Organization

    overview: (ctx: Ctx, days: number) => run(ctx, (db) => orgOverview(db, ctx.orgId, days)),

    orgCourses(ctx: Ctx, sort: 'enrolled' | 'completion' | 'title' | 'time') {
      return run(ctx, async (db) => {
        const stats = await orgCourseStats(db);
        const order = {
          enrolled: (a: (typeof stats)[number], b: (typeof stats)[number]) =>
            b.enrolled - a.enrolled,
          completion: (a: (typeof stats)[number], b: (typeof stats)[number]) =>
            b.completionRate - a.completionRate,
          title: (a: (typeof stats)[number], b: (typeof stats)[number]) =>
            a.title.localeCompare(b.title),
          time: (a: (typeof stats)[number], b: (typeof stats)[number]) =>
            b.minutesSpent - a.minutesSpent,
        }[sort];
        return stats.sort(order);
      });
    },

    group(ctx: Ctx, groupId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => ({
        summary: await groupSummary(db, groupId),
        members: await groupMembersPage(db, groupId, query),
      }));
    },

    // Courses (that course's instructors and administrators)

    courseSummary(ctx: Ctx, courseId: string, days: number) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        const [stats] = await courseStats(db, [courseId]);
        if (!stats) throw new NotFoundError('Course not found');
        return {
          stats,
          progressDistribution: await progressDistribution(
            db,
            courseId,
            stats.enrolled,
            stats.lessons,
          ),
          lessons: await lessonFunnel(db, courseId, stats.enrolled),
          trend: await courseTrend(db, courseId, days),
        };
      });
    },

    courseQuizzes(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        return quizAnalytics(db, courseId);
      });
    },

    courseLearners(
      ctx: Ctx,
      courseId: string,
      query: { limit: number; cursor?: string; filter: LearnerFilter },
    ) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        return learnersPage(db, courseId, query);
      });
    },

    learner(ctx: Ctx, courseId: string, userId: string) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        return learnerDetail(db, courseId, userId);
      });
    },

    // Across every course the caller teaches
    instructorOverview(ctx: Ctx) {
      return run(ctx, async (db) => {
        const taught = await db.courseInstructor.findMany({
          where: { userId: ctx.userId },
          select: { courseId: true },
        });
        const courseIds = taught.map((t) => t.courseId);
        const courses = await courseStats(db, courseIds);

        const needAttention = await db.enrollment.count({
          where: {
            courseId: { in: courseIds },
            status: 'ACTIVE',
            lessonActivity: {
              none: { lastViewedAt: { gte: new Date(Date.now() - AT_RISK_DAYS * DAY_MS) } },
            },
          },
        });
        const enrolled = courses.reduce((sum, c) => sum + c.enrolled, 0);
        const completed = courses.reduce((sum, c) => sum + c.completed, 0);
        return {
          totals: {
            courses: courses.length,
            enrolled,
            completed,
            completionRate: enrolled > 0 ? Math.round((completed * 1000) / enrolled) / 10 : 0,
            minutesSpent: courses.reduce((sum, c) => sum + c.minutesSpent, 0),
            needAttention,
          },
          courses: courses.sort((a, b) => b.enrolled - a.enrolled),
        };
      });
    },

    // Learners

    myQuizPerformance: (ctx: Ctx) => run(ctx, (db) => myQuizPerformance(db, ctx.userId)),
  };
}
