import type { JobContext } from '../context.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// The only code allowed to delete audit rows
export async function pruneAudit(ctx: Pick<JobContext, 'prisma' | 'log'>) {
  const cutoff = new Date(Date.now() - 400 * DAY_MS);
  const { count } = await ctx.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.audit_prune', 'on', true)`;
    return tx.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  });
  ctx.log.info({ removed: count }, 'Pruned audit log');
}
