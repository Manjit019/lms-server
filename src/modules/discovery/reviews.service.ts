import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { AppError, NotFoundError } from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';
import { toPage } from '../../shared/pagination.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { getOrgSettings } from '../settings/settings.access.js';
import { ratingSummary } from './ratings.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

export function createReviewsService(deps: { prisma: PrismaClient; storage: StorageService }) {
  const { prisma, storage } = deps;

  const reviewInclude = {
    membership: { include: { user: { select: { name: true, avatarKey: true } } } },
  } as const;

  async function listReviews(
    db: Db,
    courseId: string,
    query: { limit: number; cursor?: string },
    viewerId?: string,
  ) {
    const rows = await db.courseReview.findMany({
      where: { courseId },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
      include: reviewInclude,
    });
    const page = toPage(rows, query.limit);
    const items = await Promise.all(
      page.items.map(async (r) => ({
        id: r.id,
        rating: r.rating,
        title: r.title,
        body: r.body,
        author: {
          name: r.membership.user.name,
          avatarUrl: await signedImageUrl(storage, r.membership.user.avatarKey),
        },
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        mine: r.userId === viewerId,
      })),
    );
    return { summary: await ratingSummary(db, courseId), items, nextCursor: page.nextCursor };
  }

  async function lockForEdit(db: Db, courseId: string) {
    if (!(await curriculumRepository.lockCourse(db, courseId))) {
      throw new NotFoundError('Course not found');
    }
  }

  async function requireEligible(db: Db, ctx: Ctx, courseId: string) {
    const settings = await getOrgSettings(db, ctx.orgId);
    if (!settings?.catalog?.reviewsEnabled) {
      throw new AppError(403, 'REVIEWS_DISABLED', 'Reviews are turned off for this organization');
    }

    const teaches = await db.courseInstructor.findUnique({
      where: { courseId_userId: { courseId, userId: ctx.userId } },
    });
    if (teaches) {
      throw new AppError(403, 'REVIEW_NOT_ALLOWED', 'Instructors cannot review their own course');
    }

    const enrollment = await db.enrollment.findFirst({
      where: { courseId, userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
    });
    const progress = enrollment
      ? await db.lessonProgress.count({ where: { courseId, userId: ctx.userId } })
      : 0;
    if (!enrollment || progress === 0) {
      throw new AppError(
        403,
        'REVIEW_NOT_ALLOWED',
        'Complete at least one lesson before reviewing this course',
      );
    }
  }

  async function adjustCounters(db: Db, courseId: string, count: number, sum: number) {
    await db.course.update({
      where: { id: courseId },
      data: { ratingCount: { increment: count }, ratingSum: { increment: sum } },
    });
  }

  return {
    list(ctx: Ctx, courseId: string, query: { limit: number; cursor?: string }) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        return listReviews(db, courseId, query, ctx.userId);
      });
    },

    listPublic(orgId: string, courseId: string, query: { limit: number; cursor?: string }) {
      return withTenant(prisma, orgId, (db) => listReviews(db, courseId, query));
    },

    put(ctx: Ctx, courseId: string, input: { rating: number; title?: string; body?: string }) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        await requireEligible(db, ctx, courseId);
        await lockForEdit(db, courseId);

        const existing = await db.courseReview.findUnique({
          where: { courseId_userId: { courseId, userId: ctx.userId } },
        });
        const data = { rating: input.rating, title: input.title ?? null, body: input.body ?? null };

        const review = existing
          ? await db.courseReview.update({
              where: { id: existing.id },
              data,
              include: reviewInclude,
            })
          : await db.courseReview.create({
              data: { orgId: ctx.orgId, courseId, userId: ctx.userId, ...data },
              include: reviewInclude,
            });

        if (existing) await adjustCounters(db, courseId, 0, input.rating - existing.rating);
        else await adjustCounters(db, courseId, 1, input.rating);

        return {
          id: review.id,
          rating: review.rating,
          title: review.title,
          body: review.body,
          author: {
            name: review.membership.user.name,
            avatarUrl: await signedImageUrl(storage, review.membership.user.avatarKey),
          },
          createdAt: review.createdAt.toISOString(),
          updatedAt: review.updatedAt.toISOString(),
          mine: true,
        };
      });
    },

    removeMine(ctx: Ctx, courseId: string) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        await lockForEdit(db, courseId);
        const existing = await db.courseReview.findUnique({
          where: { courseId_userId: { courseId, userId: ctx.userId } },
        });
        if (!existing) throw new NotFoundError('You have not reviewed this course');
        await db.courseReview.delete({ where: { id: existing.id } });
        await adjustCounters(db, courseId, -1, -existing.rating);
      });
    },

    // Staff moderation: removes any review
    removeById(ctx: Ctx, courseId: string, reviewId: string) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        await lockForEdit(db, courseId);
        const review = await db.courseReview.findFirst({ where: { id: reviewId, courseId } });
        if (!review) throw new NotFoundError('Review not found');
        await db.courseReview.delete({ where: { id: review.id } });
        await adjustCounters(db, courseId, -1, -review.rating);
      });
    },
  };
}
