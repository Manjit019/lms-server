import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import type { OrgRole, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { processImage, signedImageUrl } from '../../shared/files/images.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

const detailInclude = {
  categories: { include: { category: { select: { id: true, name: true, slug: true } } } },
  instructors: {
    orderBy: { position: 'asc' },
    include: {
      membership: {
        include: {
          user: { select: { id: true, name: true, headline: true, bio: true, avatarKey: true } },
        },
      },
    },
  },
  prerequisites: { include: { prerequisite: { select: { id: true, title: true, slug: true } } } },
} satisfies Prisma.CourseInclude;

type CourseWithRelations = Prisma.CourseGetPayload<{ include: typeof detailInclude }>;

export function createMetadataService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  log: FastifyBaseLogger;
}) {
  const { prisma, storage, log } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function toDetails(c: CourseWithRelations) {
    const [thumbnailUrl, instructors] = await Promise.all([
      signedImageUrl(storage, c.thumbnailKey),
      Promise.all(
        c.instructors.map(async (i) => ({
          userId: i.membership.user.id,
          name: i.membership.user.name,
          headline: i.membership.user.headline,
          bio: i.membership.user.bio,
          avatarUrl: await signedImageUrl(storage, i.membership.user.avatarKey),
        })),
      ),
    ]);

    return {
      id: c.id,
      title: c.title,
      slug: c.slug,
      summary: c.summary,
      description: c.description,
      status: c.status,
      level: c.level,
      language: c.language,
      objectives: c.objectives,
      tags: c.tags,
      keywords: c.keywords,
      thumbnailUrl,
      promoVideoUrl: c.promoVideoUrl,
      categories: c.categories.map((x) => x.category),
      instructors,
      prerequisites: c.prerequisites.map((x) => x.prerequisite),
      publishedAt: c.publishedAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  async function loadDetails(db: Db, ctx: Ctx, courseId: string) {
    await requireVisibleCourse(db, ctx, courseId);
    const course = await db.course.findUnique({
      where: { id: courseId },
      include: detailInclude,
    });
    if (!course) throw new NotFoundError('Course not found');
    return toDetails(course);
  }

  async function lockForEdit(db: Db, courseId: string) {
    if (!(await curriculumRepository.lockCourse(db, courseId))) {
      throw new NotFoundError('Course not found');
    }
  }

  async function discard(key: string | null) {
    if (!key) return;
    try {
      await storage.delete(key);
    } catch (err) {
      log.warn({ err, key }, 'Failed to delete stored object');
    }
  }

  async function currentThumbnail(db: Db, courseId: string) {
    const course = await db.course.findUnique({
      where: { id: courseId },
      select: { thumbnailKey: true },
    });
    return course?.thumbnailKey ?? null;
  }

  return {
    getDetails: (ctx: Ctx, courseId: string) => run(ctx, (db) => loadDetails(db, ctx, courseId)),

    updateMetadata(
      ctx: Ctx,
      courseId: string,
      input: {
        description?: string | null;
        level?: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'ALL_LEVELS' | null;
        language?: string;
        objectives?: string[];
        tags?: string[];
        keywords?: string[];
        promoVideoUrl?: string | null;
      },
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const data: Prisma.CourseUpdateInput = {};
        if (input.description !== undefined) data.description = input.description;
        if (input.level !== undefined) data.level = input.level;
        if (input.language !== undefined) data.language = input.language;
        if (input.objectives !== undefined) data.objectives = input.objectives;
        if (input.tags !== undefined) data.tags = [...new Set(input.tags)];
        if (input.keywords !== undefined) data.keywords = [...new Set(input.keywords)];
        if (input.promoVideoUrl !== undefined) data.promoVideoUrl = input.promoVideoUrl;

        await db.course.update({ where: { id: courseId }, data });
        return loadDetails(db, ctx, courseId);
      });
    },

    async setThumbnail(ctx: Ctx, courseId: string, upload: Buffer) {
      const processed = await processImage(upload, {
        width: 1280,
        height: 720,
        fit: 'cover',
        quality: 82,
      });
      const previous = await run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        return currentThumbnail(db, courseId);
      });

      const key = `orgs/${ctx.orgId}/courses/${courseId}/thumbnail-${randomUUID()}.webp`;
      await storage.put(key, Readable.from(processed), { contentType: 'image/webp' });

      try {
        const details = await run(ctx, async (db) => {
          await db.course.update({ where: { id: courseId }, data: { thumbnailKey: key } });
          return loadDetails(db, ctx, courseId);
        });
        await discard(previous);
        return details;
      } catch (err) {
        await discard(key);
        throw err;
      }
    },

    async removeThumbnail(ctx: Ctx, courseId: string) {
      const previous = await run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const key = await currentThumbnail(db, courseId);
        await db.course.update({ where: { id: courseId }, data: { thumbnailKey: null } });
        return key;
      });
      await discard(previous);
    },

    setCategories(ctx: Ctx, courseId: string, categoryIds: string[]) {
      const ids = [...new Set(categoryIds)];
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (
          ids.length > 0 &&
          (await db.category.count({ where: { id: { in: ids } } })) !== ids.length
        ) {
          throw new NotFoundError('Category not found');
        }
        await db.courseCategory.deleteMany({ where: { courseId } });
        if (ids.length > 0) {
          await db.courseCategory.createMany({
            data: ids.map((categoryId) => ({ orgId: ctx.orgId, courseId, categoryId })),
          });
        }
        return loadDetails(db, ctx, courseId);
      });
    },

    setPrerequisites(ctx: Ctx, courseId: string, courseIds: string[]) {
      const ids = [...new Set(courseIds)];
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (ids.includes(courseId)) {
          throw new BadRequestError('A course cannot be its own prerequisite');
        }
        if (
          ids.length > 0 &&
          (await db.course.count({ where: { id: { in: ids } } })) !== ids.length
        ) {
          throw new NotFoundError('Course not found');
        }

        const edges = await db.coursePrerequisite.findMany({
          where: { NOT: { courseId } },
          select: { courseId: true, prerequisiteId: true },
        });
        const requires = new Map<string, string[]>();
        for (const e of edges) {
          requires.set(e.courseId, [...(requires.get(e.courseId) ?? []), e.prerequisiteId]);
        }
        const seen = new Set<string>();
        const stack = [...ids];
        while (stack.length > 0) {
          const current = stack.pop() as string;
          if (current === courseId) {
            throw new ConflictError('That would create a circular prerequisite chain');
          }
          if (seen.has(current)) continue;
          seen.add(current);
          stack.push(...(requires.get(current) ?? []));
        }

        await db.coursePrerequisite.deleteMany({ where: { courseId } });
        if (ids.length > 0) {
          await db.coursePrerequisite.createMany({
            data: ids.map((prerequisiteId) => ({ orgId: ctx.orgId, courseId, prerequisiteId })),
          });
        }
        return loadDetails(db, ctx, courseId);
      });
    },

    setInstructors(ctx: Ctx, courseId: string, userIds: string[]) {
      const ids = [...new Set(userIds)];
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);

        // Only members who can teach: instructor role or higher
        const members = await db.membership.findMany({
          where: { orgId: ctx.orgId, userId: { in: ids } },
          select: { userId: true, role: true },
        });
        const eligible = members.filter((m) => roleRank[m.role] >= roleRank.INSTRUCTOR);
        if (eligible.length !== ids.length) {
          throw new BadRequestError(
            'Every instructor must be a member of this organization with the instructor role or higher',
          );
        }

        await db.courseInstructor.deleteMany({ where: { courseId } });
        await db.courseInstructor.createMany({
          data: ids.map((userId, position) => ({ orgId: ctx.orgId, courseId, userId, position })),
        });
        return loadDetails(db, ctx, courseId);
      });
    },
  };
}
