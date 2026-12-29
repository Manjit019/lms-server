import type { Course, PrismaClient } from '../../generated/prisma/client.js';
import type { CourseStatus, OrgRole } from '../../generated/prisma/enums.js';
import { hasPermission } from '../../shared/auth/permissions.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import type { Db } from '../../shared/db/tenant.js';
import { withTenant } from '../../shared/db/tenant.js';
import { ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { recordAudit } from '../audit/audit.js';
import { coursesRepository as courses } from './courses.repository.js';

type Ctx = { orgId: string; role: OrgRole };

const toCourse = (c: Course) => ({
  id: c.id,
  orgId: c.orgId,
  title: c.title,
  slug: c.slug,
  summary: c.summary,
  status: c.status,
  publishedAt: c.publishedAt?.toISOString() ?? null,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});

export function createCoursesService(prisma: PrismaClient) {
  const canSeeDrafts = (role: OrgRole) => hasPermission(role, 'courses:write');

  async function getVisible(db: Db, ctx: Ctx, courseId: string) {
    const course = await courses.findById(db, courseId);
    if (!course || (course.status !== 'PUBLISHED' && !canSeeDrafts(ctx.role))) {
      throw new NotFoundError('Course not found');
    }
    return course;
  }

  const slugTaken = () => new ConflictError('A course with this slug already exists');

  return {
    async list(ctx: Ctx, query: { limit: number; cursor?: string; status?: CourseStatus }) {
      const status = canSeeDrafts(ctx.role) ? query.status : 'PUBLISHED';
      const rows = await withTenant(prisma, ctx.orgId, (db) =>
        courses.list(db, {
          status,
          limit: query.limit,
          cursor: query.cursor,
        }),
      );
      const page = toPage(rows, query.limit);
      return { items: page.items.map(toCourse), nextCursor: page.nextCursor };
    },

    async get(ctx: Ctx, courseId: string) {
      const course = await withTenant(prisma, ctx.orgId, (db) => getVisible(db, ctx, courseId));
      return toCourse(course);
    },

    async create(
      ctx: Ctx & { userId: string },
      input: { title: string; slug: string; summary?: string },
    ) {
      try {
        const course = await withTenant(prisma, ctx.orgId, async (db) => {
          const created = await courses.create(db, {
            ...input,
            orgId: ctx.orgId,
            createdById: ctx.userId,
          });
          await db.courseInstructor.create({
            data: { orgId: ctx.orgId, courseId: created.id, userId: ctx.userId, position: 0 },
          });
          return created;
        });
        return toCourse(course);
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async update(
      ctx: Ctx,
      courseId: string,
      input: { title?: string; slug?: string; summary?: string | null },
    ) {
      try {
        const course = await withTenant(prisma, ctx.orgId, async (db) => {
          await getVisible(db, ctx, courseId);
          return courses.update(db, courseId, input);
        });
        return toCourse(course);
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async setStatus(ctx: Ctx, courseId: string, status: CourseStatus) {
      const course = await withTenant(prisma, ctx.orgId, async (db) => {
        const existing = await getVisible(db, ctx, courseId);
        return courses.update(db, courseId, {
          status,
          ...(status === 'PUBLISHED' && !existing.publishedAt && { publishedAt: new Date() }),
        });
      });
      await recordAudit(prisma, {
        orgId: ctx.orgId,
        action: 'course.status_changed',
        targetType: 'user',
      });

      return toCourse(course);
    },

    async remove(ctx: Ctx, courseId: string) {
      await withTenant(prisma, ctx.orgId, async (db) => {
        await getVisible(db, ctx, courseId);
        await courses.delete(db, courseId);
      });
    },
  };
}
