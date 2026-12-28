import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// Exports are kept for a week; failed ones are cleared after the same time
export async function pruneExports(ctx: JobContext) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true } });
  let removed = 0;

  for (const { id } of orgs) {
    const expired = await withTenant(ctx.prisma, id, async (db) => {
      const rows = await db.reportExport.findMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date() } },
            { status: 'FAILED', createdAt: { lt: new Date(Date.now() - 7 * DAY_MS) } },
          ],
        },
        select: { id: true, fileKey: true },
      });
      await db.reportExport.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      return rows;
    });

    for (const row of expired) {
      if (!row.fileKey) continue;
      try {
        await ctx.storage.delete(row.fileKey);
      } catch (err) {
        ctx.log.warn({ err, key: row.fileKey }, 'Failed to delete an expired export file');
      }
    }
    removed += expired.length;
  }
  ctx.log.info({ removed }, 'Pruned expired exports');
}
