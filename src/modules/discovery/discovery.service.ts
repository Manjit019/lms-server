import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';
import type { createMetadataService } from '../catalog/metadata.service.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { resolveSettings, type SettingsOverrides } from '../settings/settings.registry.js';
import { searchCourseIds } from './discovery.queries.js';
import type { CatalogQuery } from './discovery.schema.js';
import { averageOf, ratingSummary } from './ratings.js';

type MemberCtx = { orgId: string; role: OrgRole; userId: string };

export function createDiscoveryService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  metadata: ReturnType<typeof createMetadataService>;
}) {
  const { prisma, storage, metadata } = deps;

  // Cards for a list of course ids, in the order given
  async function toCards(db: Db, ids: string[], viewerId?: string) {
    if (ids.length === 0) return [];

    const courses = await db.course.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        slug: true,
        title: true,
        summary: true,
        level: true,
        language: true,
        tags: true,
        thumbnailKey: true,
        publishedAt: true,
        ratingCount: true,
        ratingSum: true,
        featuredAt: true,
      },
    });
    const learners = await db.enrollment.groupBy({
      by: ['courseId'],
      where: { courseId: { in: ids }, status: { not: 'DROPPED' } },
      _count: { _all: true },
    });
    const lessons = await db.lesson.groupBy({
      by: ['courseId'],
      where: { courseId: { in: ids } },
      _count: { _all: true },
      _sum: { durationSeconds: true },
    });
    const teachers = await db.courseInstructor.findMany({
      where: { courseId: { in: ids } },
      orderBy: { position: 'asc' },
      include: { membership: { include: { user: { select: { id: true, name: true } } } } },
    });
    const categories = await db.courseCategory.findMany({
      where: { courseId: { in: ids } },
      include: { category: { select: { id: true, name: true, slug: true } } },
    });
    const mine = viewerId
      ? await db.enrollment.findMany({
          where: { userId: viewerId, courseId: { in: ids } },
          select: { courseId: true, status: true },
        })
      : [];

    const byId = new Map(courses.map((c) => [c.id, c]));
    const learnerCount = new Map(learners.map((l) => [l.courseId, l._count._all]));
    const lessonStats = new Map(lessons.map((l) => [l.courseId, l]));
    const myStatus = new Map(mine.map((e) => [e.courseId, e.status]));

    const ordered = ids.flatMap((id) => {
      const course = byId.get(id);
      return course ? [course] : [];
    });

    return Promise.all(
      ordered.map(async (c) => ({
        id: c.id,
        slug: c.slug,
        title: c.title,
        summary: c.summary,
        level: c.level,
        language: c.language,
        tags: c.tags,
        thumbnailUrl: await signedImageUrl(storage, c.thumbnailKey),
        publishedAt: c.publishedAt?.toISOString() ?? null,
        rating: { average: averageOf(c.ratingSum, c.ratingCount), count: c.ratingCount },
        learnerCount: learnerCount.get(c.id) ?? 0,
        lessonCount: lessonStats.get(c.id)?._count._all ?? 0,
        durationSeconds: lessonStats.get(c.id)?._sum.durationSeconds ?? 0,
        featured: c.featuredAt !== null,
        instructors: teachers
          .filter((t) => t.courseId === c.id)
          .map((t) => ({ userId: t.membership.user.id, name: t.membership.user.name })),
        categories: categories.filter((x) => x.courseId === c.id).map((x) => x.category),
        myEnrollment: viewerId ? (myStatus.get(c.id) ?? null) : undefined,
      })),
    );
  }

  async function search(orgId: string, query: CatalogQuery, viewerId?: string) {
    return withTenant(prisma, orgId, async (db) => {
      const { ids, total } = await searchCourseIds(db, orgId, query);
      return {
        items: await toCards(db, ids, viewerId),
        page: query.page,
        pageSize: query.pageSize,
        total,
      };
    });
  }

  async function featured(orgId: string, viewerId?: string) {
    return withTenant(prisma, orgId, async (db) => {
      const rows = await db.course.findMany({
        where: { status: 'PUBLISHED', featuredAt: { not: null } },
        orderBy: { featuredAt: 'desc' },
        take: 12,
        select: { id: true },
      });
      return toCards(
        db,
        rows.map((r) => r.id),
        viewerId,
      );
    });
  }

  return {
    search,
    featured,

    async setFeatured(ctx: MemberCtx, courseId: string, isFeatured: boolean) {
      await withTenant(prisma, ctx.orgId, async (db) => {
        const course = await db.course.findUnique({
          where: { id: courseId },
          select: { status: true },
        });
        if (!course) throw new NotFoundError('Course not found');
        if (isFeatured && course.status !== 'PUBLISHED') {
          throw new ConflictError('Publish the course before featuring it');
        }
        await db.course.update({
          where: { id: courseId },
          data: { featuredAt: isFeatured ? new Date() : null },
        });
      });
    },

    // Rule-based for now
    recommended(ctx: MemberCtx, limit = 8) {
      return withTenant(prisma, ctx.orgId, async (db) => {
        const mine = await db.enrollment.findMany({
          where: { userId: ctx.userId },
          select: { courseId: true, status: true },
        });
        const mineIds = mine.map((e) => e.courseId);
        const completed = new Set(
          mine.filter((e) => e.status === 'COMPLETED').map((e) => e.courseId),
        );

        // What the learner seems interested in: the categories and tags of their courses
        const taken = await db.course.findMany({
          where: { id: { in: mineIds } },
          select: { tags: true, categories: { select: { categoryId: true } } },
        });
        const tagWeight = new Map<string, number>();
        const categoryWeight = new Map<string, number>();
        for (const course of taken) {
          for (const tag of course.tags) tagWeight.set(tag, (tagWeight.get(tag) ?? 0) + 1);
          for (const { categoryId } of course.categories) {
            categoryWeight.set(categoryId, (categoryWeight.get(categoryId) ?? 0) + 1);
          }
        }

        const candidates = await db.course.findMany({
          where: { status: 'PUBLISHED', id: { notIn: mineIds } },
          orderBy: { id: 'desc' },
          take: 100,
          select: {
            id: true,
            tags: true,
            ratingCount: true,
            ratingSum: true,
            categories: { select: { categoryId: true } },
            prerequisites: { select: { prerequisiteId: true } },
          },
        });
        const learners = await db.enrollment.groupBy({
          by: ['courseId'],
          where: { courseId: { in: candidates.map((c) => c.id) }, status: { not: 'DROPPED' } },
          _count: { _all: true },
        });
        const learnerCount = new Map(learners.map((l) => [l.courseId, l._count._all]));

        const ranked = candidates
          // Don't recommend what the learner can't enroll in yet
          .filter((c) => c.prerequisites.every((p) => completed.has(p.prerequisiteId)))
          .map((c) => {
            const sharedCategories = c.categories.reduce(
              (n, x) => n + (categoryWeight.get(x.categoryId) ?? 0),
              0,
            );
            const sharedTags = c.tags.reduce((n, t) => n + (tagWeight.get(t) ?? 0), 0);
            const average = averageOf(c.ratingSum, c.ratingCount) ?? 0;
            const score =
              3 * sharedCategories +
              2 * sharedTags +
              (average >= 4.5 ? 1 : 0) +
              Math.log10(1 + (learnerCount.get(c.id) ?? 0));
            return { id: c.id, score };
          })
          .sort((a, b) => b.score - a.score || (a.id < b.id ? 1 : -1))
          .slice(0, limit);

        return toCards(
          db,
          ranked.map((r) => r.id),
          ctx.userId,
        );
      });
    },

    // Public catalog

    async resolvePublicOrg(slug: string) {
      const org = await prisma.organization.findUnique({ where: { slug } });
      const settings = org ? resolveSettings((org.settings ?? {}) as SettingsOverrides) : null;
      if (!org || !settings?.catalog?.publicCatalog) throw new NotFoundError('Catalog not found');
      return { org, settings };
    },

    async publicOrgInfo(
      org: { name: string; slug: string; description: string | null; logoKey: string | null },
      settings: ReturnType<typeof resolveSettings>,
    ) {
      return {
        name: org.name,
        slug: org.slug,
        description: org.description,
        logoUrl: await signedImageUrl(storage, org.logoKey),
        primaryColor: settings?.branding?.primaryColor ?? '#000000',
        language: settings?.locale?.language ?? 'en',
        supportEmail: settings?.contact?.supportEmail ?? null,
        website: settings?.contact?.website ?? null,
      };
    },

    async publicCourse(orgId: string, courseSlug: string) {
      const courseId = await withTenant(prisma, orgId, async (db) => {
        const course = await db.course.findFirst({
          where: { slug: courseSlug, status: 'PUBLISHED' },
          select: { id: true },
        });
        if (!course) throw new NotFoundError('Course not found');
        return course.id;
      });

      // Reuse the member view, as an anonymous learner would see it
      const details = await metadata.getDetails({ orgId, role: 'LEARNER', userId: '' }, courseId);

      const extras = await withTenant(prisma, orgId, async (db) => {
        const sections = await curriculumRepository.outline(db, courseId);
        const learners = await db.enrollment.count({
          where: { courseId, status: { not: 'DROPPED' } },
        });
        return {
          rating: await ratingSummary(db, courseId),
          learnerCount: learners,
          outline: sections.map((s) => ({
            id: s.id,
            title: s.title,
            position: s.position,
            lessons: s.lessons.map((l) => ({
              id: l.id,
              title: l.title,
              type: l.type,
              durationSeconds: l.durationSeconds,
              isPreview: l.isPreview,
            })),
          })),
        };
      });
      return { ...details, ...extras };
    },

    publicPreviewLesson(orgId: string, courseSlug: string, lessonId: string) {
      return withTenant(prisma, orgId, async (db) => {
        const course = await db.course.findFirst({
          where: { slug: courseSlug, status: 'PUBLISHED' },
          select: { id: true },
        });
        const lesson = course
          ? await curriculumRepository.findLesson(db, course.id, lessonId)
          : null;
        if (!lesson || !lesson.isPreview) throw new NotFoundError('Preview Lesson not found');
        return {
          id: lesson.id,
          title: lesson.title,
          type: lesson.type,
          content: lesson.content,
          videoUrl: lesson.videoUrl,
          durationSeconds: lesson.durationSeconds,
        };
      });
    },

    async publicCourseId(orgId: string, courseSlug: string) {
      return withTenant(prisma, orgId, async (db) => {
        const course = await db.course.findFirst({
          where: { slug: courseSlug, status: 'PUBLISHED' },
          select: { id: true },
        });
        if (!course) throw new NotFoundError('Course not found');
        return course.id;
      });
    },

    async publicCategories(orgId: string) {
      return withTenant(prisma, orgId, async (db) => {
        const rows = await db.category.findMany({
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
        });
        const counts = await db.courseCategory.groupBy({
          by: ['categoryId'],
          where: { course: { status: 'PUBLISHED' } },
          _count: { _all: true },
        });
        const countOf = new Map(counts.map((c) => [c.categoryId, c._count._all]));
        const node = (c: (typeof rows)[number]) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          description: c.description,
          position: c.position,
          courseCount: countOf.get(c.id) ?? 0,
        });
        return rows
          .filter((c) => c.parentId === null)
          .map((p) => ({
            ...node(p),
            children: rows.filter((c) => c.parentId === p.id).map(node),
          }));
      });
    },
  };
}
