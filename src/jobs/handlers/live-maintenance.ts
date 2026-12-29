import { recordEvent } from '../../modules/events/events.js';
import { closeOpenIntervals } from '../../modules/live/live.attendance.js';
import { withTenant } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const MIN = 60_000;

/**
 * Every minute: remind learners of sessions starting within 15 minutes (once), and end
 * sessions that stayed LIVE long after their end time
 */
export async function liveMaintenance(ctx: Pick<JobContext, 'prisma' | 'log'>) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true } });

  for (const { id } of orgs) {
    await withTenant(ctx.prisma, id, async (db) => {
      const now = new Date();

      const soon = await db.liveSession.findMany({
        where: {
          status: 'SCHEDULED',
          reminderSentAt: null,
          startsAt: { gt: now, lte: new Date(now.getTime() + 15 * MIN) },
        },
        select: { id: true, hostId: true },
      });
      for (const session of soon) {
        await recordEvent(db, 'live.starting', {
          orgId: id,
          actorId: session.hostId,
          payload: { sessionId: session.id },
        });
        await db.liveSession.update({ where: { id: session.id }, data: { reminderSentAt: now } });
      }

      const stale = await db.liveSession.findMany({
        where: { status: 'LIVE', endsAt: { lt: new Date(now.getTime() - 180 * MIN) } },
        select: { id: true },
      });
      for (const session of stale) {
        await closeOpenIntervals(db, session.id, now);
        await db.liveSession.update({
          where: { id: session.id },
          data: { status: 'ENDED', endedAt: now },
        });
      }

      // Recordings whose final webhook never arrived
      await db.liveRecording.updateMany({
        where: {
          status: { in: ['STARTING', 'RECORDING', 'PROCESSING'] },
          startedAt: { lt: new Date(now.getTime() - 6 * 60 * MIN) },
        },
        data: { status: 'FAILED', error: 'Timed out waiting for the recorder', endedAt: now },
      });
    });
  }
}
