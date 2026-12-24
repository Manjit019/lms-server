import type { PrismaClient } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant } from '../../shared/db/tenant.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';

type Ctx = { orgId: string };

const MAX_DEPTH_MESSAGE = 'Categories can be nested only two levels deep';

export function createCategoriesService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(prisma, ctx.orgId, fn);

  const slugTaken = () => new ConflictError('A category with this slug already exists');

  return {
    // Two levels: top-level categories, each with its subcategories
    list(ctx: Ctx) {
      return run(ctx, async (db) => {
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
          .map((parent) => ({
            ...node(parent),
            children: rows.filter((c) => c.parentId === parent.id).map(node),
          }));
      });
    },

    async create(
      ctx: Ctx,
      input: {
        name: string;
        slug: string;
        description?: string;
        parentId?: string;
        position?: number;
      },
    ) {
      try {
        return await run(ctx, async (db) => {
          if (input.parentId) {
            const parent = await db.category.findUnique({ where: { id: input.parentId } });
            if (!parent) throw new NotFoundError('Parent category not found');
            if (parent.parentId !== null) throw new BadRequestError(MAX_DEPTH_MESSAGE);
          }
          return db.category.create({
            data: {
              orgId: ctx.orgId,
              name: input.name,
              slug: input.slug,
              description: input.description ?? null,
              parentId: input.parentId ?? null,
              position: input.position ?? 0,
            },
          });
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async update(
      ctx: Ctx,
      categoryId: string,
      input: {
        name?: string;
        slug?: string;
        description?: string | null;
        parentId?: string | null;
        position?: number;
      },
    ) {
      try {
        return await run(ctx, async (db) => {
          const existing = await db.category.findUnique({ where: { id: categoryId } });
          if (!existing) throw new NotFoundError('Category not found');

          if (input.parentId) {
            if (input.parentId === categoryId) {
              throw new BadRequestError('A category cannot be its own parent');
            }
            const parent = await db.category.findUnique({ where: { id: input.parentId } });
            if (!parent) throw new NotFoundError('Parent category not found');
            const hasChildren = await db.category.count({ where: { parentId: categoryId } });
            if (parent.parentId !== null || hasChildren > 0) {
              throw new BadRequestError(MAX_DEPTH_MESSAGE);
            }
          }
          return db.category.update({ where: { id: categoryId }, data: input });
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    remove(ctx: Ctx, categoryId: string) {
      return run(ctx, async (db) => {
        if (!(await db.category.findUnique({ where: { id: categoryId } }))) {
          throw new NotFoundError('Category not found');
        }
        if ((await db.category.count({ where: { parentId: categoryId } })) > 0) {
          throw new ConflictError('Remove or move its subcategories first');
        }
        if ((await db.courseCategory.count({ where: { categoryId } })) > 0) {
          throw new ConflictError('Courses still use this category');
        }
        await db.category.delete({ where: { id: categoryId } });
      });
    },

    tagSuggestions(ctx: Ctx) {
      return run(
        ctx,
        (db) =>
          db.$queryRaw<{ tag: string; count: number }[]>`
          SELECT tag, count(*)::int AS count
          FROM courses, unnest(tags) AS tag
          WHERE status = 'PUBLISHED'
          GROUP BY tag
          ORDER BY count DESC, tag ASC
          LIMIT 100`,
      );
    },
  };
}
