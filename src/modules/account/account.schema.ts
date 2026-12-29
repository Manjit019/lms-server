import { z } from 'zod';
import { localeSchema, timezoneSchema } from '../../shared/validation.js';

const themeSchema = z.enum(['SYSTEM', 'LIGHT', 'DARK']);
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(1).max(128);

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export const profileSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  bio: z.string().nullable(),
  headline: z.string().nullable(),
  timezone: z.string(),
  locale: z.string(),
  theme: themeSchema,
  emailVerified: z.boolean(),
  twoFactorEnabled: z.boolean(),
  avatarUrl: z.string().nullable(),
  createdAt: z.string(),
});

export const updateProfileBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    bio: z.string().trim().max(500).nullable(),
    headline: z.string().trim().max(120).nullable(),
    timezone: timezoneSchema,
    locale: localeSchema,
    theme: themeSchema,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field');

export const changePasswordBodySchema = z
  .object({ currentPassword: password, newPassword: z.string().min(8).max(128) })
  .refine((body) => body.currentPassword !== body.newPassword, {
    message: 'The new password must be different from the current one',
    path: ['newPassword'],
  });

export const changeEmailBodySchema = z.object({ newEmail: email, password });
export const deleteAccountBodySchema = z.object({ password });

export const sessionParamsSchema = z.object({ sessionId: z.string().uuid() });

export const sessionSchema = z.object({
  id: z.string().uuid(),
  current: z.boolean(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  signedInAt: z.string(),
  lastActiveAt: z.string(),
});
