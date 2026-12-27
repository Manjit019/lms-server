import type { PrismaClient } from '../../generated/prisma/client.js';
import { withTenant } from '../../shared/db/tenant.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/app-error.js';
import type { Ctx } from './messages.shared.js';

export function createBlocksService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(prisma, ctx.orgId, fn);

  return {
    list(ctx: Ctx) {
      return run(ctx, async (db) => {
        const rows = await db.userBlock.findMany({
          where: { blockerId: ctx.userId },
          orderBy: { createdAt: 'desc' },
          include: { blocked: { include: { user: { select: { id: true, name: true } } } } },
        });
        return rows.map((r) => ({
          userId: r.blocked.user.id,
          name: r.blocked.user.name,
          blockedAt: r.createdAt.toISOString(),
        }));
      });
    },

    // Idempotent
    block(ctx: Ctx, userId: string) {
      return run(ctx, async (db) => {
        if (userId === ctx.userId) throw new BadRequestError('You cannot block yourself');
        const member = await db.membership.findUnique({
          where: { orgId_userId: { orgId: ctx.orgId, userId } },
          select: { userId: true },
        });
        if (!member) throw new NotFoundError('Person not found');
        await db.userBlock.upsert({
          where: { blockerId_blockedId: { blockerId: ctx.userId, blockedId: userId } },
          create: { orgId: ctx.orgId, blockerId: ctx.userId, blockedId: userId },
          update: {},
        });
      });
    },

    unblock(ctx: Ctx, userId: string) {
      return run(ctx, async (db) => {
        await db.userBlock.deleteMany({ where: { blockerId: ctx.userId, blockedId: userId } });
      });
    },
  };
}
