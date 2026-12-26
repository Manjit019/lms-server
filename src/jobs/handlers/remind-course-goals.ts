import { withTenant } from '../../shared/db/tenant.js';
import { recordEvent } from '../../modules/events/events.js';
import type { JobContext } from '../context.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offsetDays: number) =>
  new Date(`${new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10)}T00:00:00Z`);

export async function remindCourseGoals(ctx: Pick<JobContext, 'prisma' | 'log'>) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true } });
  let reminded = 0;

  for (const { id: orgId } of orgs) {
    reminded += await withTenant(ctx.prisma, orgId, async (db) => {
      const goals = await db.courseGoal.findMany({
        where: {
          remindedAt: null,
          dueDate: { gte: day(-1), lte: day(2) },
          enrollment: { status: 'ACTIVE' },
        },
      });

      for (const goal of goals) {
        await db.courseGoal.update({
          where: { courseId_userId: { courseId: goal.courseId, userId: goal.userId } },
          data: { remindedAt: new Date() },
        });
        await recordEvent(db, 'goal.course_reminder', {
          orgId,
          payload: {
            courseId: goal.courseId,
            userId: goal.userId,
            dueDate: goal.dueDate.toISOString().slice(0, 10),
          },
        });
      }
      return goals.length;
    });
  }

  ctx.log.info({ organizations: orgs.length, reminded }, 'Sent course goal reminders');
}
