import { createHash, randomBytes } from 'node:crypto';
import { verify } from '@node-rs/argon2';
import type { Redis } from 'ioredis';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError, BadRequestError, ConflictError } from '../../shared/errors/app-error.js';
import { recordAudit } from '../audit/audit.js';
import { recordEvent } from '../events/events.js';
import { decryptSecret, encryptSecret } from './two-factor.crypto.js';

type Meta = { ip?: string; userAgent?: string };
export type SecondFactor = { code?: string; recoveryCode?: string };

const STEP_SECONDS = 30;
const RECOVERY_COUNT = 10;

const hashRecovery = (code: string) =>
  createHash('sha256').update(code.replace(/[\s-]/g, '').toLowerCase()).digest('hex');

const newRecoveryCode = () => {
  const raw = randomBytes(5).toString('hex');
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
};

const totpFor = (base32: string, label: string) =>
  new TOTP({
    issuer: 'LMS',
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: STEP_SECONDS,
    secret: Secret.fromBase32(base32),
  });

export function createTwoFactorService(deps: { prisma: PrismaClient; redis: Redis }) {
  const { prisma, redis } = deps;

  async function requirePassword(userId: string, password: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verify(user.passwordHash, password))) {
      throw new AppError(400, 'INVALID_PASSWORD', 'Password is incorrect');
    }
    return user;
  }

  // Accepts a code once: the same code can't be replayed inside its 30 second window
  async function consumeTotp(userId: string, base32: string, code: string) {
    const delta = totpFor(base32, 'check').validate({ token: code, window: 1 });
    if (delta === null) return false;
    const step = Math.floor(Date.now() / 1000 / STEP_SECONDS) + delta;
    return (await redis.set(`totp:used:${userId}:${step}`, '1', 'EX', 120, 'NX')) === 'OK';
  }

  async function checkSecondFactor(
    userId: string,
    input: SecondFactor,
  ): Promise<'totp' | 'recovery' | null> {
    const stored = await prisma.twoFactor.findUnique({ where: { userId } });
    if (!stored?.enabledAt) return null;

    if (input.code) {
      return (await consumeTotp(userId, decryptSecret(stored.secretEnc), input.code))
        ? 'totp'
        : null;
    }
    if (input.recoveryCode) {
      const row = await prisma.recoveryCode.findUnique({
        where: { codeHash: hashRecovery(input.recoveryCode) },
      });
      if (!row || row.userId !== userId || row.usedAt) return null;
      // Only one request can flip usedAt from null
      const { count } = await prisma.recoveryCode.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      return count === 1 ? 'recovery' : null;
    }
    return null;
  }

  async function requireSecondFactor(userId: string, input: SecondFactor) {
    if (!(await checkSecondFactor(userId, input)))
      throw new BadRequestError('That code is not valid');
  }

  const freshCodes = () => Array.from({ length: RECOVERY_COUNT }, newRecoveryCode);

  return {
    checkSecondFactor,

    async isEnabled(userId: string) {
      const stored = await prisma.twoFactor.findUnique({
        where: { userId },
        select: { enabledAt: true },
      });
      return Boolean(stored?.enabledAt);
    },

    async status(userId: string) {
      const stored = await prisma.twoFactor.findUnique({
        where: { userId },
        select: { enabledAt: true },
      });
      const remaining = stored?.enabledAt
        ? await prisma.recoveryCode.count({ where: { userId, usedAt: null } })
        : 0;
      return { enabled: Boolean(stored?.enabledAt), recoveryCodesRemaining: remaining };
    },

    //create a pending secret. Nothing changes for sign-in until it is confirmed.
    async begin(userId: string, password: string) {
      const user = await requirePassword(userId, password);
      const existing = await prisma.twoFactor.findUnique({ where: { userId } });
      if (existing?.enabledAt) throw new ConflictError('Two-factor authentication is already on');

      const base32 = new Secret({ size: 20 }).base32;
      await prisma.twoFactor.upsert({
        where: { userId },
        create: { userId, secretEnc: encryptSecret(base32) },
        update: { secretEnc: encryptSecret(base32) },
      });
      const otpauthUrl = totpFor(base32, user.email).toString();
      return { secret: base32, otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl) };
    },

    //prove the app works by entering a code. Returns the recovery codes, once.
    async enable(userId: string, code: string, meta: Meta) {
      const stored = await prisma.twoFactor.findUnique({ where: { userId } });
      if (!stored) throw new BadRequestError('Start the setup first');
      if (stored.enabledAt) throw new ConflictError('Two-factor authentication is already on');
      if (!(await consumeTotp(userId, decryptSecret(stored.secretEnc), code))) {
        throw new BadRequestError('That code is not valid');
      }

      const codes = freshCodes();
      await prisma.$transaction(async (tx) => {
        await tx.twoFactor.update({ where: { userId }, data: { enabledAt: new Date() } });
        await tx.recoveryCode.deleteMany({ where: { userId } });
        await tx.recoveryCode.createMany({
          data: codes.map((c) => ({ userId, codeHash: hashRecovery(c) })),
        });
        await recordEvent(tx, 'account.2fa_enabled', { actorId: userId, payload: { userId } });
      });
      await recordAudit(prisma, { ...meta, actorId: userId, action: 'auth.2fa_enabled' });
      return { recoveryCodes: codes };
    },

    async disable(userId: string, password: string, factor: SecondFactor, meta: Meta) {
      await requirePassword(userId, password);
      await requireSecondFactor(userId, factor);
      await prisma.$transaction(async (tx) => {
        await tx.recoveryCode.deleteMany({ where: { userId } });
        await tx.twoFactor.delete({ where: { userId } });
        await recordEvent(tx, 'account.2fa_disabled', { actorId: userId, payload: { userId } });
      });
      await recordAudit(prisma, { ...meta, actorId: userId, action: 'auth.2fa_disabled' });
    },

    async regenerateRecoveryCodes(
      userId: string,
      password: string,
      factor: SecondFactor,
      meta: Meta,
    ) {
      await requirePassword(userId, password);
      await requireSecondFactor(userId, factor);
      const codes = freshCodes();
      await prisma.$transaction([
        prisma.recoveryCode.deleteMany({ where: { userId } }),
        prisma.recoveryCode.createMany({
          data: codes.map((c) => ({ userId, codeHash: hashRecovery(c) })),
        }),
      ]);
      await recordAudit(prisma, {
        ...meta,
        actorId: userId,
        action: 'auth.2fa_recovery_regenerated',
      });
      return { recoveryCodes: codes };
    },
  };
}
