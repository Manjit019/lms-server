import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { computeStreak, localDay, weekStart } from './learning.days.js';
import { outlineLessons } from './learning.outline.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const HEARTBEAT_MAX_SECONDS = 60;
const FIRST_HEARTBEAT_MAX_SECONDS = 30;
const HEARTBEAT_SLACK_SECONDS = 5;

type HistoryType = 'enrolled' | 'lesson_completed' | 'quiz_submitted' | 'course_completed';
type HistoryEntry = {
  type: HistoryType;
  at: Date;
  courseId: string;
  lessonId?: string;
  scorePercent?: number;
  passed?: boolean;
};

export function createActivityService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  // Only enrolled learners are tracked
  const activeEnrollment = (db: Db, ctx: Ctx, courseId: string) =>
    db.enrollment.findFirst({
      where: { courseId, userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
    });

  async function courseTitles(db: Db, ids: string[]) {
    const rows = await db.course.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, title: true },
    });
    return new Map(rows.map((c) => [c.id, c.title]));
  }

  async function lessonTitles(db: Db, ids: string[]) {
    const rows = await db.lesson.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, title: true },
    });
    return new Map(rows.map((l) => [l.id, l.title]));
  }

  // The days (in the learner's time zone) with any learning: tracked time, a completed
  // lesson, or a submitted quiz. Newest first.
  async function activeDays(db: Db, userId: string, timezone: string, since: Date) {
    const sinceDay = localDay(timezone, since);
    const rows = await db.$queryRaw<{ day: string }[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS day FROM (
        SELECT day AS d FROM learning_days
          WHERE user_id = ${userId}::uuid AND active_seconds > 0 AND day >= ${sinceDay}::date
        UNION
        SELECT ((completed_at AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}::text)::date
          FROM lesson_progress WHERE user_id = ${userId}::uuid AND completed_at >= ${since}
        UNION
        SELECT ((submitted_at AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}::text)::date
          FROM quiz_attempts WHERE user_id = ${userId}::uuid AND submitted_at >= ${since}
      ) days
      ORDER BY d DESC`;
    return rows.map((r) => r.day);
  }

  return {
    // Called when a learner opens a lesson: counts the visit, returns where to resume
    view(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError('Lesson not found');
        }
        if (!(await activeEnrollment(db, ctx, courseId))) {
          return { positionSeconds: 0, tracked: false };
        }

        const activity = await db.lessonActivity.upsert({
          where: { lessonId_userId: { lessonId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, courseId, lessonId, userId: ctx.userId },
          update: { lastViewedAt: new Date(), viewCount: { increment: 1 } },
        });
        return { positionSeconds: activity.positionSeconds, tracked: true };
      });
    },

    // Save the video position and learning time while the student is watching.
    heartbeat(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      input: { positionSeconds: number; activeSeconds?: number },
    ) {
      return run(ctx, async (db) => {
        if (!(await activeEnrollment(db, ctx, courseId))) return; // not tracked
        if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError('Lesson not found');
        }

        const now = new Date();
        const key = { lessonId_userId: { lessonId, userId: ctx.userId } };
        const previous = await db.lessonActivity.findUnique({ where: key });

        const ceiling = previous?.lastHeartbeatAt
          ? Math.floor((now.getTime() - previous.lastHeartbeatAt.getTime()) / 1000) +
            HEARTBEAT_SLACK_SECONDS
          : FIRST_HEARTBEAT_MAX_SECONDS;
        const credited = Math.max(
          0,
          Math.min(input.activeSeconds ?? 0, HEARTBEAT_MAX_SECONDS, ceiling),
        );

        await db.lessonActivity.upsert({
          where: key,
          create: {
            orgId: ctx.orgId,
            courseId,
            lessonId,
            userId: ctx.userId,
            positionSeconds: input.positionSeconds,
            timeSpentSeconds: credited,
            lastHeartbeatAt: now,
          },
          update: {
            positionSeconds: input.positionSeconds,
            lastViewedAt: now,
            lastHeartbeatAt: now,
            timeSpentSeconds: { increment: credited },
          },
        });

        if (credited > 0) {
          const user = await db.user.findUnique({
            where: { id: ctx.userId },
            select: { timezone: true },
          });
          const day = new Date(`${localDay(user?.timezone ?? 'UTC', now)}T00:00:00Z`);
          await db.learningDay.upsert({
            where: { orgId_userId_day: { orgId: ctx.orgId, userId: ctx.userId, day } },
            create: { orgId: ctx.orgId, userId: ctx.userId, day, activeSeconds: credited },
            update: { activeSeconds: { increment: credited } },
          });
        }
      });
    },

    recent(ctx: Ctx, limit: number) {
      return run(ctx, async (db) => {
        const rows = await db.lessonActivity.findMany({
          where: { userId: ctx.userId },
          orderBy: { lastViewedAt: 'desc' },
          take: limit,
          include: { lesson: { select: { title: true, type: true } } },
        });
        const titles = await courseTitles(
          db,
          rows.map((r) => r.courseId),
        );
        const completed = await db.lessonProgress.findMany({
          where: { userId: ctx.userId, lessonId: { in: rows.map((r) => r.lessonId) } },
          select: { lessonId: true },
        });
        const done = new Set(completed.map((p) => p.lessonId));

        return rows.map((r) => ({
          courseId: r.courseId,
          courseTitle: titles.get(r.courseId) ?? '',
          lessonId: r.lessonId,
          lessonTitle: r.lesson.title,
          lessonType: r.lesson.type,
          lastViewedAt: r.lastViewedAt.toISOString(),
          positionSeconds: r.positionSeconds,
          completed: done.has(r.lessonId),
        }));
      });
    },

    // Find the next lesson for each active course.
    continueLearning(ctx: Ctx, limit: number) {
      return run(ctx, async (db) => {
        const enrollments = await db.enrollment.findMany({
          where: { userId: ctx.userId, status: 'ACTIVE' },
          select: { courseId: true, enrolledAt: true },
        });
        if (enrollments.length === 0) return [];

        const courseIds = enrollments.map((e) => e.courseId);
        const lastSeen = await db.lessonActivity.groupBy({
          by: ['courseId'],
          where: { userId: ctx.userId, courseId: { in: courseIds } },
          _max: { lastViewedAt: true },
        });
        const lastSeenAt = new Map(lastSeen.map((g) => [g.courseId, g._max.lastViewedAt]));
        const recency = (e: (typeof enrollments)[number]) =>
          (lastSeenAt.get(e.courseId) ?? e.enrolledAt).getTime();

        const chosen = [...enrollments].sort((a, b) => recency(b) - recency(a)).slice(0, limit);
        const courses = await db.course.findMany({
          where: { id: { in: chosen.map((e) => e.courseId) }, status: 'PUBLISHED' },
          select: { id: true, title: true, slug: true },
        });
        const courseById = new Map(courses.map((c) => [c.id, c]));

        const result = [];
        for (const enrollment of chosen) {
          const course = courseById.get(enrollment.courseId);
          if (!course) continue;

          const lessons = await outlineLessons(db, course.id);
          const progress = await db.lessonProgress.findMany({
            where: { courseId: course.id, userId: ctx.userId },
            select: { lessonId: true },
          });
          const done = new Set(progress.map((p) => p.lessonId));
          const activities = await db.lessonActivity.findMany({
            where: { courseId: course.id, userId: ctx.userId },
            orderBy: { lastViewedAt: 'desc' },
          });

          // Resume the lesson last opened if it isn't finished; otherwise the first unfinished one
          const lastOpened = activities[0];
          const resume =
            lastOpened && !done.has(lastOpened.lessonId)
              ? lessons.find((l) => l.id === lastOpened.lessonId)
              : undefined;
          const target = resume ?? lessons.find((l) => !done.has(l.id));
          const saved = target ? activities.find((a) => a.lessonId === target.id) : undefined;

          result.push({
            courseId: course.id,
            courseTitle: course.title,
            courseSlug: course.slug,
            completedLessons: done.size,
            totalLessons: lessons.length,
            next: target
              ? {
                  lessonId: target.id,
                  title: target.title,
                  type: target.type,
                  positionSeconds: saved?.positionSeconds ?? 0,
                }
              : null,
          });
        }
        return result;
      });
    },

    // Everything the learner has done, newest first, merged from the places it's recorded
    history(ctx: Ctx, query: { limit: number; before?: string }) {
      return run(ctx, async (db) => {
        const before = query.before ? new Date(query.before) : new Date();
        const { limit } = query;
        const userId = ctx.userId;

        const completions = await db.lessonProgress.findMany({
          where: { userId, completedAt: { lt: before } },
          orderBy: { completedAt: 'desc' },
          take: limit,
          select: { courseId: true, lessonId: true, completedAt: true },
        });
        const attempts = await db.quizAttempt.findMany({
          where: { userId, status: 'SUBMITTED', submittedAt: { lt: before } },
          orderBy: { submittedAt: 'desc' },
          take: limit,
          select: {
            courseId: true,
            submittedAt: true,
            scorePercent: true,
            passed: true,
            quiz: { select: { lessonId: true } },
          },
        });
        const enrolled = await db.enrollment.findMany({
          where: { userId, enrolledAt: { lt: before } },
          orderBy: { enrolledAt: 'desc' },
          take: limit,
          select: { courseId: true, enrolledAt: true },
        });
        const finished = await db.enrollment.findMany({
          where: { userId, completedAt: { lt: before } },
          orderBy: { completedAt: 'desc' },
          take: limit,
          select: { courseId: true, completedAt: true },
        });

        const entries: HistoryEntry[] = [
          ...completions.map((c) => ({
            type: 'lesson_completed' as const,
            at: c.completedAt,
            courseId: c.courseId,
            lessonId: c.lessonId,
          })),
          ...attempts.flatMap((a) =>
            a.submittedAt
              ? [
                  {
                    type: 'quiz_submitted' as const,
                    at: a.submittedAt,
                    courseId: a.courseId,
                    lessonId: a.quiz.lessonId,
                    scorePercent: a.scorePercent ?? 0,
                    passed: a.passed ?? false,
                  },
                ]
              : [],
          ),
          ...enrolled.map((e) => ({
            type: 'enrolled' as const,
            at: e.enrolledAt,
            courseId: e.courseId,
          })),
          ...finished.flatMap((e) =>
            e.completedAt
              ? [{ type: 'course_completed' as const, at: e.completedAt, courseId: e.courseId }]
              : [],
          ),
        ].sort((a, b) => b.at.getTime() - a.at.getTime());

        const page = entries.slice(0, limit);
        const courses = await courseTitles(
          db,
          page.map((e) => e.courseId),
        );
        const lessons = await lessonTitles(
          db,
          page.flatMap((e) => (e.lessonId ? [e.lessonId] : [])),
        );

        return {
          items: page.map((e) => ({
            type: e.type,
            at: e.at.toISOString(),
            courseId: e.courseId,
            courseTitle: courses.get(e.courseId) ?? '',
            lessonId: e.lessonId ?? null,
            lessonTitle: e.lessonId ? (lessons.get(e.lessonId) ?? null) : null,
            scorePercent: e.scorePercent ?? null,
            passed: e.passed ?? null,
          })),
          nextBefore: entries.length > limit ? (page.at(-1)?.at.toISOString() ?? null) : null,
        };
      });
    },

    stats(ctx: Ctx) {
      return run(ctx, async (db) => {
        const user = await db.user.findUnique({
          where: { id: ctx.userId },
          select: { timezone: true },
        });
        const timezone = user?.timezone ?? 'UTC';
        const today = localDay(timezone);
        const startOfWeek = weekStart(today);

        const days = await activeDays(
          db,
          ctx.userId,
          timezone,
          new Date(Date.now() - 400 * DAY_MS),
        );
        const streak = computeStreak(days, today);

        const secondsByDay = new Map(
          (
            await db.learningDay.findMany({
              where: { userId: ctx.userId, day: { gte: new Date(`${startOfWeek}T00:00:00Z`) } },
            })
          ).map((d) => [d.day.toISOString().slice(0, 10), d.activeSeconds]),
        );
        const weekSeconds = [...secondsByDay.values()].reduce((sum, s) => sum + s, 0);

        const recent = await db.lessonProgress.findMany({
          where: { userId: ctx.userId, completedAt: { gte: new Date(Date.now() - 8 * DAY_MS) } },
          select: { completedAt: true },
        });
        const completedDays = recent.map((r) => localDay(timezone, r.completedAt));

        const totalSeconds = await db.learningDay.aggregate({
          where: { userId: ctx.userId },
          _sum: { activeSeconds: true },
        });

        return {
          timezone,
          streak,
          today: {
            minutes: Math.floor((secondsByDay.get(today) ?? 0) / 60),
            lessons: completedDays.filter((d) => d === today).length,
          },
          thisWeek: {
            minutes: Math.floor(weekSeconds / 60),
            lessons: completedDays.filter((d) => d >= startOfWeek).length,
          },
          totals: {
            minutes: Math.floor((totalSeconds._sum.activeSeconds ?? 0) / 60),
            lessonsCompleted: await db.lessonProgress.count({ where: { userId: ctx.userId } }),
            coursesCompleted: await db.enrollment.count({
              where: { userId: ctx.userId, status: 'COMPLETED' },
            }),
          },
        };
      });
    },
  };
}
