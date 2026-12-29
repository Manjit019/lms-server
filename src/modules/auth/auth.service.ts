import { hash, verify } from '@node-rs/argon2';
import type { EmailTokenType, PrismaClient } from '../../generated/prisma/client.js';
import { createUsersRepository, toPublicUser } from '../users/users.repository.js';
import { env } from '../../config/env.js';
import { generateOpaqueToken, hashToken } from './auth.tokens.js';
import { randomUUID } from 'node:crypto';
import {
  AppError,
  BadRequestError,
  ConflictError,
  UnauthorizedError,
} from '../../shared/errors/app-error.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import type { Redis } from 'ioredis';
import type { Jobs } from '../../infra/queue/queues.js';
import type { FastifyBaseLogger } from 'fastify';
import { createSessionRevocation } from './session-revocation.js';
import { recordEvent } from '../events/events.js';
import { createTwoFactorService } from './two-factor.service.js';
import { recordAudit } from '../audit/audit.js';

type ClientMeta = {
  ip?: string;
  userAgent?: string;
};

const DUMMY_HASH = await hash('dummy_password_hash');

export function createAuthService(
  prisma: PrismaClient,
  redis: Redis,
  signAccessToken: (userId: string, sessionId: string) => string,
  jobs: Jobs,
  log: FastifyBaseLogger,
) {
  const { revokeFamily, revokeAllSessions } = createSessionRevocation(prisma, redis);
  const twoFactor = createTwoFactorService({ prisma, redis });

  const users = createUsersRepository(prisma);
  const refreshTtlMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

  const LOCK_SECONDS = env.LOGIN_LOCK_MINUTES * 60;
  const CHALLENGE_SECONDS = 300;
  const MAX_CHALLENGE_TRIES = 3;

  const failKey = (email: string) => `login:fail:${email}`;
  const lockKey = (email: string) => `login:lock:${email}`;
  const challengeKey = (token: string) => `2fa:challenge:${hashToken(token)}`;

  async function issueTokens(userId: string, familyId: string, meta: ClientMeta) {
    const refreshToken = generateOpaqueToken();
    await prisma.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + refreshTtlMs),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });

    return {
      accessToken: signAccessToken(userId, familyId),
      refreshToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async function enqueue(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      log.warn({ err }, 'Failed to enqueue background job');
    }
  }

  const invalidLink = () => new BadRequestError('This link is invalid or has expired');

  // Single use, even if two requests race: only one can flip usedAt from null
  async function claimEmailToken(token: string, type: EmailTokenType) {
    const stored = await prisma.emailToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });

    if (!stored || stored.type !== type || stored.usedAt || stored.expiresAt < new Date()) {
      throw invalidLink();
    }
    const { count } = await prisma.emailToken.updateMany({
      where: { id: stored.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count === 0) throw invalidLink();
    return { userId: stored.userId, newEmail: stored.newEmail };
  }

  async function assertNotLocked(email: string) {
    const remaining = await redis.ttl(lockKey(email));
    if (remaining > 0) {
      throw new AppError(
        429,
        'ACCOUNT_LOCKED',
        `Too many failed attempts. Try again in ${Math.ceil(remaining / 60)} minutes.`,
      );
    }
  }

  async function recordFailure(email: string, userId: string | undefined, meta: ClientMeta) {
    const failures = await redis.incr(failKey(email));
    if (failures === 1) await redis.expire(failKey(email), LOCK_SECONDS);
    if (failures < env.LOGIN_MAX_FAILURES) return;

    await redis.set(lockKey(email), '1', 'EX', LOCK_SECONDS);
    await redis.del(failKey(email));
    if (userId) {
      await recordAudit(prisma, { ...meta, actorId: userId, action: 'auth.login_locked' }, log);
      await enqueue(async () => {
        await recordEvent(prisma, 'account.locked', { actorId: userId, payload: { userId } });
      });
    }
  }

  return {
    async register(input: { email: string; password: string; name: string }, meta: ClientMeta) {
      const passwordHash = await hash(input.password);
      try {
        const user = await users.create({
          email: input.email,
          passwordHash,
          name: input.name,
        });
        const tokens = await issueTokens(user.id, randomUUID(), meta);
        await enqueue(() => jobs.sendVerifyEmail(user.id));
        return { user: toPublicUser(user), ...tokens };
      } catch (err) {
        if ((err as { code?: string }).code === 'P2002') {
          throw new ConflictError('An account with this email already exists');
        }
        throw err;
      }
    },

    async login(input: { email: string; password: string }, meta: ClientMeta) {
      await assertNotLocked(input.email);

      const user = await users.findByEmail(input.email);
      const passwordOk = await verify(user?.passwordHash ?? DUMMY_HASH, input.password);

      if (!user || !passwordOk || user.status !== 'ACTIVE') {
        await recordFailure(input.email, user?.id, meta);
        throw new UnauthorizedError('Invalid email or password');
      }

      if (await twoFactor.isEnabled(user.id)) {
        const challengeToken = generateOpaqueToken();
        await redis.set(challengeKey(challengeToken), user.id, 'EX', CHALLENGE_SECONDS);
        return { twoFactorRequired: true as const, challengeToken, expiresIn: CHALLENGE_SECONDS };
      }

      await redis.del(failKey(input.email));
      await recordAudit(
        prisma,
        { ...meta, actorId: user.id, action: 'auth.login', metadata: { method: 'password' } },
        log,
      );

      const tokens = await issueTokens(user.id, randomUUID(), meta);
      return { user: toPublicUser(user), ...tokens };
    },

    async loginWithTwoFactor(
      input: { challengeToken: string; code?: string; recoveryCode?: string },
      meta: ClientMeta,
    ) {
      const key = challengeKey(input.challengeToken);
      const userId = await redis.get(key);
      if (!userId) throw new UnauthorizedError('This sign-in expired. Please start again.');

      const user = await users.findById(userId);
      if (!user || user.status !== 'ACTIVE')
        throw new UnauthorizedError('This sign-in expired. Please start again.');
      await assertNotLocked(user.email);

      const tries = await redis.incr(`${key}:tries`);
      await redis.expire(`${key}:tries`, CHALLENGE_SECONDS);
      if (tries > MAX_CHALLENGE_TRIES) {
        await redis.del(key, `${key}:tries`);
        await recordFailure(user.email, user.id, meta);
        throw new UnauthorizedError('Too many attempts. Please sign in again.');
      }

      const method = await twoFactor.checkSecondFactor(userId, input);
      if (!method) {
        await recordFailure(user.email, user.id, meta);
        throw new UnauthorizedError('That code is not valid');
      }

      await redis.del(key, `${key}:tries`, failKey(user.email));
      await recordAudit(
        prisma,
        { ...meta, actorId: userId, action: 'auth.login', metadata: { method } },
        log,
      );
      if (method === 'recovery') {
        await recordAudit(
          prisma,
          { ...meta, actorId: userId, action: 'auth.2fa_recovery_used' },
          log,
        );
      }
      const tokens = await issueTokens(userId, randomUUID(), meta);
      return { user: toPublicUser(user), ...tokens };
    },

    async refresh(refreshToken: string, meta: ClientMeta) {
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(refreshToken) },
        include: { user: true },
      });

      if (!stored) throw new UnauthorizedError('Invalid refresh token');

      if (stored.revokedAt) {
        await revokeFamily(stored.familyId);
        throw new UnauthorizedError('Invalid refresh token');
      }
      if (stored.expiresAt < new Date() || stored.user.status !== 'ACTIVE') {
        throw new UnauthorizedError('Invalid refresh token');
      }

      const { count } = await prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      if (count === 0) throw new UnauthorizedError('Invalid refresh token');

      return issueTokens(stored.userId, stored.familyId, meta);
    },

    async logout(refreshToken: string) {
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(refreshToken) },
      });
      if (stored) await revokeFamily(stored.familyId);
    },

    async verifyEmail(token: string) {
      const { userId } = await claimEmailToken(token, 'VERIFY_EMAIL');
      await prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: new Date() },
      });
    },

    async resendVerification(userId: string) {
      const user = await users.findById(userId);
      if (!user || user.emailVerifiedAt) return;
      // At most one email per minute per user
      if (!(await redis.set(`throttle:verify:${userId}`, '1', 'EX', 60, 'NX'))) return;
      await enqueue(() => jobs.sendVerifyEmail(userId));
    },

    async forgotPassword(email: string) {
      if (!(await redis.set(`throttle:reset:${email}`, '1', 'EX', 60, 'NX'))) return;
      await enqueue(() => jobs.sendPasswordReset(email));
    },

    async resetPassword(token: string, newPassword: string) {
      const { userId } = await claimEmailToken(token, 'PASSWORD_RESET');
      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { passwordHash: await hash(newPassword) },
        });
        await recordEvent(tx, 'account.password_changed', {
          actorId: userId,
          payload: { userId },
        });
      });
      await revokeAllSessions(userId);
    },

    async confirmEmailChange(token: string) {
      const { userId, newEmail } = await claimEmailToken(token, 'CHANGE_EMAIL');
      if (!newEmail) throw invalidLink();
      try {
        await prisma.$transaction(async (tx) => {
          const before = await tx.user.findUniqueOrThrow({
            where: { id: userId },
            select: { email: true },
          });
          await tx.user.update({
            where: { id: userId },
            data: { email: newEmail, emailVerifiedAt: new Date() },
          });
          await recordEvent(tx, 'account.email_changed', {
            actorId: userId,
            payload: { userId, oldEmail: before.email, newEmail },
          });
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictError('That email address is already in use');
        throw err;
      }
      await revokeAllSessions(userId);
    },

    async getProfile(userId: string) {
      const user = await users.findById(userId);
      if (!user || user.status !== 'ACTIVE') {
        throw new UnauthorizedError('Account not available');
      }
      return toPublicUser(user);
    },
  };
}
