import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db/tenant.js';
import type { CatalogQuery } from './discovery.schema.js';

const SEARCH_VECTOR = Prisma.sql`course_search_vector(c.title, c.tags, c.keywords, c.summary, c.description)`;

export async function searchCourseIds(db: Db, orgId: string, query: CatalogQuery) {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`c.org_id = ${orgId}::uuid`,
    Prisma.sql`c.status = 'PUBLISHED'`,
  ];

  if (query.level) conditions.push(Prisma.sql`c.level = ${query.level}::course_level`);
  if (query.language) conditions.push(Prisma.sql`c.language = ${query.language}`);
  if (query.tag) conditions.push(Prisma.sql`${query.tag} = ANY(c.tags)`);
  if (query.instructor) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM course_instructors ci
      WHERE ci.course_id = c.id AND ci.user_id = ${query.instructor}::uuid)`);
  }

  if (query.category) {
    const root = await db.category.findFirst({
      where: { slug: query.category },
      select: { id: true, parentId: true },
    });
    if (!root) return { ids: [] as string[], total: 0 };

    // A top-level category also covers its subcategories
    const children =
      root.parentId === null
        ? await db.category.findMany({ where: { parentId: root.id }, select: { id: true } })
        : [];
    const categoryIds = [root.id, ...children.map((c) => c.id)];
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM course_categories cc
      WHERE cc.course_id = c.id
        AND cc.category_id IN (${Prisma.join(categoryIds.map((id) => Prisma.sql`${id}::uuid`))}))`);
  }

  if (query.q) {
    conditions.push(Prisma.sql`${SEARCH_VECTOR} @@ websearch_to_tsquery('simple', ${query.q})`);
  }

  const sort =
    query.sort === 'relevance' && !query.q
      ? 'newest'
      : (query.sort ?? (query.q ? 'relevance' : 'newest'));
  const orderBy = {
    relevance: Prisma.sql`ts_rank_cd(${SEARCH_VECTOR}, websearch_to_tsquery('simple', ${query.q ?? ''})) DESC, c.published_at DESC NULLS LAST, c.id`,
    newest: Prisma.sql`c.published_at DESC NULLS LAST, c.id DESC`,
    popular: Prisma.sql`(SELECT count(*) FROM enrollments e WHERE e.course_id = c.id AND e.status <> 'DROPPED') DESC, c.id DESC`,
    // Smoothed average: a course with one 5-star review doesn't outrank one with 100 reviews at 4.8
    rating: Prisma.sql`((c.rating_sum + 3 * 4.0) / (c.rating_count + 3)) DESC, c.rating_count DESC, c.id DESC`,
    title: Prisma.sql`lower(c.title) ASC, c.id`,
  }[sort];

  const rows = await db.$queryRaw<{ id: string; total: number }[]>(Prisma.sql`
    SELECT c.id, count(*) OVER ()::int AS total
    FROM courses c
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY ${orderBy}
    LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`);

  return { ids: rows.map((r) => r.id), total: rows[0]?.total ?? 0 };
}
