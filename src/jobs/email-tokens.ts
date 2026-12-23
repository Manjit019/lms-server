import type { EmailTokenType, PrismaClient } from '../generated/prisma/client.js';
import { generateOpaqueToken, hashToken } from '../modules/auth/auth.tokens.js';

const TTL_MS: Record<EmailTokenType, number> = {
  VERIFY_EMAIL: 24 * 60 * 60 * 1000,
  PASSWORD_RESET: 60 * 60 * 1000,
  CHANGE_EMAIL: 60 * 60 * 1000,
};

export async function issueEmailToken(
  prisma: PrismaClient,
  userId: string,
  type: EmailTokenType,
  extra: { newEmail?: string } = {},
) {
  const token = generateOpaqueToken();
  await prisma.$transaction([
    prisma.emailToken.deleteMany({ where: { userId, type, usedAt: null } }),
    prisma.emailToken.create({
      data: {
        userId,
        type,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + TTL_MS[type]),
        ...(extra.newEmail ? { newEmail: extra.newEmail } : {}),
      },
    }),
  ]);
  return token;
}
