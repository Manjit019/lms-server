import { env } from '../../config/env.js';
import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// Removes finished recordings (and their files) older than the retention period
export async function pruneRecordings(ctx: JobContext, opts: { days?: number } = {}) {
  const days = opts.days ?? env.RECORDING_RETENTION_DAYS;
  if (days <= 0) return;

  const orgs = await ctx.prisma.organization.findMany({ select: { id: true } });
  let removed = 0;

  for (const { id } of orgs) {
    const cutoff = new Date(Date.now() - days * DAY_MS);
    const old = await withTenant(ctx.prisma, id, async (db) => {
      const rows = await db.liveRecording.findMany({
        where: {
          status: { in: ['READY', 'FAILED'] },
          //   startedAt: { lt: new Date(Date.now() - days * DAY_MS) },
          endedAt: { lt: cutoff },
        },
        select: { id: true, fileKey: true, status: true },
      });
      await db.liveRecording.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      return rows;
    });

    for (const row of old) {
      if (row.status !== 'READY') continue; // a failed recording has no file
      try {
        await ctx.storage.delete(row.fileKey);
      } catch (err) {
        ctx.log.warn({ err, key: row.fileKey }, 'Failed to delete an expired recording');
      }
    }
    removed += old.length;
  }
  ctx.log.info({ removed }, 'Pruned old recordings');
}
