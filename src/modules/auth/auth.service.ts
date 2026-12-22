import { hash, verify } from "@node-rs/argon2";
import type { EmailTokenType, PrismaClient } from "../../generated/prisma/client.js";
import { createUsersRepository, toPublicUser } from "../users/users.repository.js";
import { env } from "../../config/env.js";
import { generateOpaqueToken, hashToken } from "./auth.tokens.js";
import { randomUUID } from "node:crypto";
import { BadRequestError, ConflictError, UnauthorizedError } from "../../shared/errors/app-error.js";
import type {Redis} from "ioredis";
import type { Jobs } from "../../infra/queue/queues.js";
import type { FastifyBaseLogger } from "fastify";

type ClientMeta = {
  ip?: string;
  userAgent?: string;
};

const DUMMY_HASH = await hash("dummy_password_hash");

export function createAuthService(
  prisma: PrismaClient,
  redis: Redis,
  signAccessToken: (userId: string, sessionId: string) => string,
  jobs: Jobs,
  log: FastifyBaseLogger,
) {
  const users = createUsersRepository(prisma);
  const refreshTtlMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

  async function issueTokens(
    userId: string,
    familyId: string,
    meta: ClientMeta,
  ) {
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

  const revokeFamily = async (familyId: string) => {
    await prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await redis.set(
      `revoked:sid:${familyId}`,
      "1",
      "EX",
      env.ACCESS_TOKEN_TTL_SECONDS,
    );
  };

  async function enqueue(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      log.warn({ err }, "Failed to enqueue background job");
    }
  }

  async function revokeAllSessions(userId: string) {
    const active = await prisma.refreshToken.findMany({
      where: { userId, revokedAt: null },
      select: { familyId: true },
      distinct: ["familyId"],
    });
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await Promise.all(
      active.map((f) =>
        redis.set(
          `revoked:sid:${f.familyId}`,
          "1",
          "EX",
          env.ACCESS_TOKEN_TTL_SECONDS,
        ),
      ),
    );
  }

  const invalidLink = () =>
    new BadRequestError("This link is invalid or has expired");

  // Single use, even if two requests race: only one can flip usedAt from null
  async function claimEmailToken(token: string, type: EmailTokenType) {
    const stored = await prisma.emailToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (
      !stored ||
      stored.type !== type ||
      stored.usedAt ||
      stored.expiresAt < new Date()
    ) {
      throw invalidLink();
    }
    const { count } = await prisma.emailToken.updateMany({
      where: { id: stored.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count === 0) throw invalidLink();
    return stored.userId;
  }

  return {
    async register(
      input: { email: string; password: string; name: string },
      meta: ClientMeta,
    ) {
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
        if ((err as { code?: string }).code === "P2002") {
          throw new ConflictError("An account with this email already exists");
        }
        throw err;
      }
    },

    async login(input: { email: string; password: string }, meta: ClientMeta) {
      const user = await users.findByEmail(input.email);
      const passwordOk = await verify(
        user?.passwordHash ?? DUMMY_HASH,
        input.password,
      );

      if (!user || !passwordOk || user.status !== "ACTIVE") {
        throw new UnauthorizedError("Invalid email or password");
      }
      const tokens = await issueTokens(user.id, randomUUID(), meta);
      return { user: toPublicUser(user), ...tokens };
    },

    async refresh(refreshToken: string, meta: ClientMeta) {
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(refreshToken) },
        include: { user: true },
      });

      if (!stored) throw new UnauthorizedError("Invalid refresh token");

      if (stored.revokedAt) {
        await revokeFamily(stored.familyId);
        throw new UnauthorizedError("Invalid refresh token");
      }
      if (stored.expiresAt < new Date() || stored.user.status !== "ACTIVE") {
        throw new UnauthorizedError("Invalid refresh token");
      }

      const { count } = await prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      if (count === 0) throw new UnauthorizedError("Invalid refresh token");

      return issueTokens(stored.userId, stored.familyId, meta);
    },

    async logout(refreshToken: string) {
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(refreshToken) },
      });
      if (stored) await revokeFamily(stored.familyId);
    },

    async verifyEmail(token: string) {
      const userId = await claimEmailToken(token, "VERIFY_EMAIL");
      await prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: new Date() },
      });
    },

    async resendVerification(userId: string) {
      const user = await users.findById(userId);
      if (!user || user.emailVerifiedAt) return;
      // At most one email per minute per user
      if (!(await redis.set(`throttle:verify:${userId}`, "1", "EX", 60, "NX")))
        return;
      await enqueue(() => jobs.sendVerifyEmail(userId));
    },

    async forgotPassword(email: string) {
      if (!(await redis.set(`throttle:reset:${email}`, "1", "EX", 60, "NX")))
        return;
      await enqueue(() => jobs.sendPasswordReset(email));
    },

    async resetPassword(token: string, newPassword: string) {
      const userId = await claimEmailToken(token, "PASSWORD_RESET");
      await prisma.user.update({
        where: { id: userId },
        data: { passwordHash: await hash(newPassword) },
      });
      await revokeAllSessions(userId);
    },

    async getProfile(userId: string) {
      const user = await users.findById(userId);
      if (!user || user.status !== "ACTIVE") {
        throw new UnauthorizedError("Account not available");
      }
      return toPublicUser(user);
    },
  };
}
