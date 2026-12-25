import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

export async function reconcileRatings(ctx: Pick<JobContext, 'prisma' | 'log'>) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true } });
  let fixed = 0;

  for (const { id } of orgs) {
    fixed += await withTenant(ctx.prisma, id, async (db) => {
      const changed = await db.$executeRaw`
        UPDATE courses c
        SET rating_count = r.cnt, rating_sum = r.total
        FROM (
          SELECT course_id, count(*)::int AS cnt, sum(rating)::int AS total
          FROM course_reviews GROUP BY course_id
        ) r
        WHERE c.id = r.course_id AND (c.rating_count <> r.cnt OR c.rating_sum <> r.total)`;
      const cleared = await db.$executeRaw`
        UPDATE courses SET rating_count = 0, rating_sum = 0
        WHERE (rating_count <> 0 OR rating_sum <> 0)
          AND NOT EXISTS (SELECT 1 FROM course_reviews r WHERE r.course_id = courses.id)`;
      return changed + cleared;
    });
  }
  ctx.log.info({ organizations: orgs.length, fixed }, 'Reconciled course ratings');
}
