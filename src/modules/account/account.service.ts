import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { hash, verify } from '@node-rs/argon2';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { PrismaClient, User } from '../../generated/prisma/client.js';
import type { Jobs } from '../../infra/queue/queues.js';
import type { StorageService } from '../../infra/storage/storage.js';
import {
  AppError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from '../../shared/errors/app-error.js';
import { createSessionRevocation } from '../auth/session-revocation.js';
import { createUsersRepository } from '../users/users.repository.js';
import { processImage } from '../../shared/files/images.js';
import { recordEvent } from '../events/events.js';

const invalidPassword = () => new AppError(400, 'INVALID_PASSWORD', 'Password is incorrect');

export function createAccountService(deps: {
  prisma: PrismaClient;
  redis: Redis;
  storage: StorageService;
  jobs: Jobs;
  log: FastifyBaseLogger;
}) {
  const { prisma, redis, storage, jobs, log } = deps;
  const users = createUsersRepository(prisma);
  const sessions = createSessionRevocation(prisma, redis);

  async function getUser(userId: string) {
    const user = await users.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedError('Account not available');
    return user;
  }

  async function requirePassword(user: User, password: string) {
    if (!(await verify(user.passwordHash, password))) throw invalidPassword();
  }

  const avatarUrl = (key: string | null) =>
    key
      ? storage.getDownloadUrl(key, {
          fileName: 'avatar.webp',
          contentType: 'image/webp',
          expiresInSeconds: 3600,
          inline: true,
        })
      : Promise.resolve(null);

  async function toProfile(user: User) {
    const second = await prisma.twoFactor.findUnique({
      where: { userId: user.id },
      select: { enabledAt: true },
    });
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      bio: user.bio,
      headline: user.headline,
      timezone: user.timezone,
      locale: user.locale,
      theme: user.theme,
      emailVerified: user.emailVerifiedAt !== null,
      twoFactorEnabled: Boolean(second?.enabledAt),
      avatarUrl: await avatarUrl(user.avatarKey),
      createdAt: user.createdAt.toISOString(),
    };
  }

  async function discard(key: string | null) {
    if (!key) return;
    try {
      await storage.delete(key);
    } catch (err) {
      log.warn({ err, key }, 'Failed to delete stored object');
    }
  }

  return {
    async getProfile(userId: string) {
      return toProfile(await getUser(userId));
    },

    async updateProfile(
      userId: string,
      input: {
        name?: string;
        bio?: string | null;
        headline?: string | null;
        timezone?: string;
        locale?: string;
        theme?: 'SYSTEM' | 'LIGHT' | 'DARK';
      },
    ) {
      await getUser(userId);
      return toProfile(await prisma.user.update({ where: { id: userId }, data: input }));
    },

    async setAvatar(userId: string, upload: Buffer) {
      const user = await getUser(userId);
      const processed = await processImage(upload, { width: 256, height: 256, fit: 'cover' });

      const key = `users/${userId}/avatar-${randomUUID()}.webp`;
      await storage.put(key, Readable.from(processed), { contentType: 'image/webp' });

      let updated: User;
      try {
        updated = await prisma.user.update({ where: { id: userId }, data: { avatarKey: key } });
      } catch (err) {
        await discard(key);
        throw err;
      }
      await discard(user.avatarKey);
      return toProfile(updated);
    },

    async removeAvatar(userId: string) {
      const user = await getUser(userId);
      await prisma.user.update({ where: { id: userId }, data: { avatarKey: null } });
      await discard(user.avatarKey);
    },

    async changePassword(
      userId: string,
      currentSessionId: string,
      input: { currentPassword: string; newPassword: string },
    ) {
      const user = await getUser(userId);
      await requirePassword(user, input.currentPassword);

      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { passwordHash: await hash(input.newPassword) },
        });
        await recordEvent(tx, 'account.password_changed', {
          actorId: userId,
          payload: { userId },
        });
      });
      await sessions.revokeAllSessions(userId, currentSessionId);
    },

    async requestEmailChange(userId: string, input: { newEmail: string; password: string }) {
      const user = await getUser(userId);
      await requirePassword(user, input.password);

      if (input.newEmail === user.email) {
        throw new BadRequestError('That is already your email address');
      }
      if (await users.findByEmail(input.newEmail)) {
        throw new ConflictError('That email address is already in use');
      }
      await jobs.sendEmailChange(userId, input.newEmail);
    },

    async listSessions(userId: string, currentSessionId: string) {
      const active = await prisma.refreshToken.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      const firstSeen = await prisma.refreshToken.groupBy({
        by: ['familyId'],
        where: { userId, familyId: { in: active.map((t) => t.familyId) } },
        _min: { createdAt: true },
      });
      const signedIn = new Map(firstSeen.map((s) => [s.familyId, s._min.createdAt]));

      return active.map((t) => ({
        id: t.familyId,
        current: t.familyId === currentSessionId,
        userAgent: t.userAgent,
        ip: t.ip,
        signedInAt: (signedIn.get(t.familyId) ?? t.createdAt).toISOString(),
        lastActiveAt: t.createdAt.toISOString(),
      }));
    },

    async revokeSession(userId: string, sessionId: string) {
      const owned = await prisma.refreshToken.findFirst({
        where: { userId, familyId: sessionId },
        select: { id: true },
      });
      if (!owned) throw new NotFoundError('Session not found');
      await sessions.revokeFamily(sessionId);
    },

    revokeOtherSessions: (userId: string, currentSessionId: string) =>
      sessions.revokeAllSessions(userId, currentSessionId),

    async deleteAccount(userId: string, password: string) {
      const user = await getUser(userId);
      await requirePassword(user, password);

      const familyIds = await sessions.activeFamilyIds(userId);

      await prisma
        .$transaction(
          async (tx) => {
            const owned = await tx.membership.findMany({
              where: { userId, role: 'OWNER' },
              select: { orgId: true },
            });

            const orgsToDelete: string[] = [];
            for (const { orgId } of owned) {
              const owners = await tx.membership.count({ where: { orgId, role: 'OWNER' } });
              if (owners > 1) continue;

              const members = await tx.membership.count({ where: { orgId } });
              if (members > 1) {
                throw new ConflictError(
                  'Transfer ownership of your organizations before deleting your account',
                );
              }
              orgsToDelete.push(orgId);
            }

            await tx.organization.deleteMany({ where: { id: { in: orgsToDelete } } });
            await tx.user.delete({ where: { id: userId } });
          },
          { isolationLevel: 'Serializable' },
        )
        .catch((err: unknown) => {
          if ((err as { code?: string }).code === 'P2034') {
            throw new ConflictError('Concurrent change, please retry');
          }
          throw err;
        });

      await sessions.denyList(familyIds);
      await discard(user.avatarKey);
    },
  };
}
