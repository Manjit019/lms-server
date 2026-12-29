import { roleRank } from '../../shared/auth/permissions.js';
import type { Db } from '../../shared/db/tenant.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { requireCourseStaff, type Ctx } from '../certificates/certificates.core.js';

export async function staffSession(db: Db, ctx: Ctx, sessionId: string) {
  const session = await db.liveSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new NotFoundError('Live session not found');
  await requireCourseStaff(db, ctx, session.courseId);
  return session;
}

// Staff and enrolled learners; everyone else gets a 404
export async function memberSession(db: Db, ctx: Ctx, sessionId: string) {
  const session = await db.liveSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new NotFoundError('Live session not found');
  const staff =
    roleRank[ctx.role] >= roleRank.ADMIN ||
    Boolean(
      await db.courseInstructor.findFirst({
        where: { courseId: session.courseId, userId: ctx.userId },
      }),
    );
  const enrolled = await db.enrollment.findFirst({
    where: {
      courseId: session.courseId,
      userId: ctx.userId,
      status: { in: ['ACTIVE', 'COMPLETED'] },
    },
    select: { id: true },
  });
  if (!staff && !enrolled) throw new NotFoundError('Live session not found');
  return { session, staff };
}
