import { z } from 'zod';
import { publicUserSchema } from '../users/users.schema.js';

const email = z.string().trim().toLowerCase().email().max(254);

export const registerBodySchema = z.object({
  email,
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
});

export const loginBodySchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(20).max(200),
});

export const tokensResponseSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number(),
});

export const authResponseSchema = tokensResponseSchema.extend({
  user: publicUserSchema,
});

export const verifyEmailBodySchema = z.object({
  token: z.string().min(20).max(200),
});

export const forgotPasswordBodySchema = z.object({ email });

export const resetPasswordBodySchema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(8).max(128),
});

export const twoFactorChallengeSchema = z.object({
  twoFactorRequired: z.literal(true),
  challengeToken: z.string(),
  expiresIn: z.number(),
});

// Signing in returns either tokens, or a challenge to answer with a second factor
export const loginResponseSchema = z.union([authResponseSchema, twoFactorChallengeSchema]);

const sixDigits = z.string().regex(/^\d{6}$/, 'Enter the 6 digit code');
const recoveryCode = z.string().min(8).max(20);

const exactlyOne = (b: { code?: string; recoveryCode?: string }) =>
  (b.code !== undefined) !== (b.recoveryCode !== undefined);

export const twoFactorLoginBodySchema = z
  .object({
    challengeToken: z.string().min(20).max(200),
    code: sixDigits.optional(),
    recoveryCode: recoveryCode.optional(),
  })
  .refine(exactlyOne, 'Provide either code or recoveryCode');

export const twoFactorSetupBodySchema = z.object({ password: z.string().min(1).max(128) });

export const twoFactorEnableBodySchema = z.object({ code: sixDigits });

export const twoFactorManageBodySchema = z
  .object({
    password: z.string().min(1).max(128),
    code: sixDigits.optional(),
    recoveryCode: recoveryCode.optional(),
  })
  .refine(exactlyOne, 'Provide either code or recoveryCode');

export const twoFactorSetupResponseSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
  qrDataUrl: z.string(),
});

export const recoveryCodesResponseSchema = z.object({ recoveryCodes: z.array(z.string()) });

export const twoFactorStatusSchema = z.object({
  enabled: z.boolean(),
  recoveryCodesRemaining: z.number().int(),
});
