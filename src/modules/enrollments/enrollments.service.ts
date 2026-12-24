import type {
  Enrollment,
  EnrollmentStatus,
  OrgRole,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { AppError, BadRequestError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { findUnmetPrerequisites } from '../catalog/prerequisites.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { coursesRepository } from '../courses/courses.repository.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { recordEvent } from '../events/events.js';
import { getOrgSettings } from '../settings/settings.access.js';
import { progressOf, syncEnrollmentStatus } from './enrollments.progress.js';
import { enrollmentsRepository as repo } from './enrollments.repository.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

const notEnrolled = () =>
  new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to track progress');

const toEnrollment = (e: Enrollment, progress: ReturnType<typeof progressOf>) => ({
  id: e.id,
  courseId: e.courseId,
  userId: e.userId,
  status: e.status,
  enrolledAt: e.enrolledAt.toISOString(),
  completedAt: e.completedAt?.toISOString() ?? null,
  progress,
});

export function createEnrollmentsService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  // Shared by self-enrollment and staff enrollment. Idempotent; re-enrolling a
  // dropped learner keeps their earlier progress.
  async function enrollUser(ctx: Ctx, courseId: string, userId: string) {
    const attempt = () =>
      run(ctx, async (db) => {
        const course = await coursesRepository.findById(db, courseId);
        if (!course || course.status !== 'PUBLISHED') throw new NotFoundError('Course not found');

        const existing = await repo.find(db, courseId, userId);
        if (existing && existing.status !== 'DROPPED') {
          const synced = await syncEnrollmentStatus(db, existing);
          return {
            created: false,
            view: toEnrollment(synced.enrollment, synced.progress),
          };
        }
        const enrollment = existing
          ? await repo.update(db, existing.id, {
              status: 'ACTIVE',
              completedAt: null,
            })
          : await repo.create(db, { orgId: ctx.orgId, courseId, userId });

        await recordEvent(db, 'enrollment.created', {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          payload: { courseId, userId, enrolledBy: ctx.userId },
        });

        const synced = await syncEnrollmentStatus(db, enrollment);
        return {
          created: true,
          view: toEnrollment(synced.enrollment, synced.progress),
        };
      });

    try {
      return await attempt();
    } catch (err) {
      if (isUniqueViolation(err)) return attempt();
      throw err;
    }
  }

  async function drop(ctx: Ctx, courseId: string, userId: string) {
    await run(ctx, async (db) => {
      const existing = await repo.find(db, courseId, userId);
      if (!existing || existing.status === 'DROPPED') {
        throw new NotFoundError('Enrollment not found');
      }
      await repo.update(db, existing.id, {
        status: 'DROPPED',
        completedAt: null,
      });
    });
  }

  return {
    async enrollSelf(ctx: Ctx, courseId: string) {
      await run(ctx, async (db) => {
        const { enrollment } = await getOrgSettings(db, ctx.orgId);
        if (!enrollment?.selfEnrollment) {
          throw new AppError(
            403,
            'SELF_ENROLLMENT_DISABLED',
            'This organization enrolls members by invitation only',
          );
        }
        if (enrollment.requireVerifiedEmail) {
          const user = await db.user.findUnique({
            where: { id: ctx.userId },
            select: { emailVerifiedAt: true },
          });
          if (!user?.emailVerifiedAt) {
            throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address to enroll');
          }
        }
        const unmet = await findUnmetPrerequisites(db, courseId, ctx.userId);
        if (unmet.length > 0) {
          throw new AppError(
            403,
            'PREREQUISITES_NOT_MET',
            `Complete these courses first: ${unmet.join(', ')}`,
          );
        }
      });
      return enrollUser(ctx, courseId, ctx.userId);
    },

    async enrollMember(ctx: Ctx, courseId: string, userId: string) {
      try {
        return await enrollUser(ctx, courseId, userId);
      } catch (err) {
        if ((err as { code?: string }).code === 'P2003') {
          throw new NotFoundError('That user is not a member of this organization');
        }
        throw err;
      }
    },

    dropSelf: (ctx: Ctx, courseId: string) => drop(ctx, courseId, ctx.userId),
    dropMember: (ctx: Ctx, courseId: string, userId: string) => drop(ctx, courseId, userId),

    getMine(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        const existing = await repo.find(db, courseId, ctx.userId);
        if (!existing || existing.status === 'DROPPED') {
          throw new NotFoundError('You are not enrolled in this course');
        }
        const synced = await syncEnrollmentStatus(db, existing);
        return {
          ...toEnrollment(synced.enrollment, synced.progress),
          completedLessonIds: synced.completedLessonIds,
        };
      });
    },

    list(
      ctx: Ctx,
      courseId: string,
      query: { limit: number; cursor?: string; status?: EnrollmentStatus },
    ) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const rows = await repo.list(db, { courseId, ...query });
        const page = toPage(rows, query.limit);

        const total = await repo.countLessons(db, courseId);
        const counts = await repo.completedCounts(
          db,
          courseId,
          page.items.map((r) => r.userId),
        );

        return {
          items: page.items.map((r) => ({
            ...toEnrollment(r, progressOf(counts.get(r.userId) ?? 0, total)),
            email: r.membership.user.email,
            name: r.membership.user.name,
          })),
          nextCursor: page.nextCursor,
        };
      });
    },

    setProgress(ctx: Ctx, courseId: string, lessonId: string, completed: boolean) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);

        // Lock first so concurrent clicks can't leave the status out of date
        if (!(await repo.lock(db, courseId, ctx.userId))) throw notEnrolled();
        const enrollment = await repo.find(db, courseId, ctx.userId);
        if (!enrollment || enrollment.status === 'DROPPED') throw notEnrolled();

        const lesson = await curriculumRepository.findLesson(db, courseId, lessonId);
        if (!lesson) throw new NotFoundError('Lesson not found');
        if (lesson.type === 'QUIZ') {
          throw new BadRequestError('Quiz lessons are completed by passing the quiz');
        }

        if (completed) {
          await repo.markComplete(db, {
            orgId: ctx.orgId,
            courseId,
            lessonId,
            userId: ctx.userId,
          });
          await recordEvent(db, 'lesson.completed', {
            orgId: ctx.orgId,
            actorId: ctx.userId,
            payload: { courseId, lessonId, userId: ctx.userId, via: 'manual' },
          });
        } else {
          await repo.markIncomplete(db, lessonId, ctx.userId);
        }

        const synced = await syncEnrollmentStatus(db, enrollment);
        return { status: synced.enrollment.status, progress: synced.progress };
      });
    },
  };
}
