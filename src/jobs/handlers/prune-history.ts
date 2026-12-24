import type { JobContext } from '../context.js';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

export async function pruneHistory(ctx: Pick<JobContext, 'prisma' | 'log'>) {
  const events = await ctx.prisma.domainEvent.deleteMany({
    where: { processedAt: { lt: daysAgo(30) } },
  });
  const failedEvents = await ctx.prisma.domainEvent.deleteMany({
    where: { failedAt: { lt: daysAgo(90) } },
  });
  const readNotifications = await ctx.prisma.notification.deleteMany({
    where: { readAt: { lt: daysAgo(90) } },
  });
  const oldNotifications = await ctx.prisma.notification.deleteMany({
    where: { createdAt: { lt: daysAgo(180) } },
  });

  ctx.log.info(
    {
      events: events.count,
      failedEvents: failedEvents.count,
      readNotifications: readNotifications.count,
      oldNotifications: oldNotifications.count,
    },
    'Pruned history',
  );
}
