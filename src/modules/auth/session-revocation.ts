import type { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

export function createSessionRevocation(prisma: PrismaClient, redis: Redis) {
  async function denyList(familyIds: string[]) {
    await Promise.all(
      familyIds.map((id) =>
        redis.set(`revoked:sid:${id}`, '1', 'EX', env.ACCESS_TOKEN_TTL_SECONDS),
      ),
    );
  }

  async function activeFamilyIds(userId: string) {
    const rows = await prisma.refreshToken.findMany({
      where: { userId, revokedAt: null },
      select: { familyId: true },
      distinct: ['familyId'],
    });
    return rows.map((r) => r.familyId);
  }

  async function revokeFamily(familyId: string) {
    await prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await denyList([familyId]);
  }

  async function revokeAllSessions(userId: string, exceptFamilyId?: string) {
    const familyIds = (await activeFamilyIds(userId)).filter((id) => id !== exceptFamilyId);
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null, familyId: { in: familyIds } },
      data: { revokedAt: new Date() },
    });
    await denyList(familyIds);
  }

  return { revokeFamily, revokeAllSessions, activeFamilyIds, denyList };
}
