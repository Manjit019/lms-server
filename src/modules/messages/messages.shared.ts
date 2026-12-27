import type { OrgRole } from '../../generated/prisma/client.js';
import { roleRank } from '../../shared/auth/permissions.js';
import type { Db } from '../../shared/db/tenant.js';
import { AppError, NotFoundError } from '../../shared/errors/app-error.js';
import { getOrgSettings } from '../settings/settings.access.js';

export type Ctx = { orgId: string; role: OrgRole; userId: string };

// One conversation per pair of people, whoever starts it
export const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export async function assertCanSend(db: Db, ctx: Ctx, otherUserId: string) {
  const me = await db.membership.findUnique({
    where: { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } },
    select: { messagingRestricted: true },
  });
  if (me?.messagingRestricted) {
    throw new AppError(
      403,
      'MESSAGING_RESTRICTED',
      'Your messaging has been restricted by an administrator',
    );
  }

  const settings = await getOrgSettings(db, ctx.orgId);
  if (!settings?.messaging?.enabled) {
    throw new AppError(
      403,
      'MESSAGING_DISABLED',
      'Direct messages are turned off for this organization',
    );
  }

  const blocked = await db.userBlock.count({
    where: {
      OR: [
        { blockerId: ctx.userId, blockedId: otherUserId },
        { blockerId: otherUserId, blockedId: ctx.userId },
      ],
    },
  });

  if (blocked > 0) throw new AppError(403, 'MESSAGING_BLOCKED', 'You cannot message this person');
  return settings;
}

export async function assertMayStart(
  db: Db,
  ctx: Ctx,
  recipientId: string,
  settings: Awaited<ReturnType<typeof getOrgSettings>>,
) {
  const recipient = await db.membership.findUnique({
    where: { orgId_userId: { orgId: ctx.orgId, userId: recipientId } },
    select: { role: true },
  });
  if (!recipient) throw new NotFoundError('Person not found');

  const mine = roleRank[ctx.role];
  const theirs = roleRank[recipient.role];
  if (mine >= roleRank.ADMIN || theirs >= roleRank.ADMIN) return;
  if (mine >= roleRank.INSTRUCTOR && theirs >= roleRank.INSTRUCTOR) return;

  const teaches = (teacherId: string, learnerId: string) =>
    db.courseInstructor.count({
      where: {
        userId: teacherId,
        course: { enrollments: { some: { userId: learnerId, status: { not: 'DROPPED' } } } },
      },
    });
  if (
    (await teaches(ctx.userId, recipientId)) > 0 ||
    (await teaches(recipientId, ctx.userId)) > 0
  ) {
    return;
  }

  if (settings?.messaging?.learnerToLearner) return;
  throw new AppError(
    403,
    'MESSAGING_NOT_ALLOWED',
    'You can only message instructors of your courses and administrators',
  );
}
