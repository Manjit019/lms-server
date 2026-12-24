import { z } from 'zod';
import { pageSchema, paginationQuerySchema } from '../../shared/pagination.js';
import { NOTIFICATION_TYPE_LIST } from './notification-types.js';

export const notificationParamsSchema = z.object({ notificationId: z.string().uuid() });

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const notificationSchema = z.object({
  id: z.string().uuid(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});

export const notificationPageSchema = pageSchema(notificationSchema);

export const unreadCountSchema = z.object({ count: z.number().int() });

export const preferenceSchema = z.object({
  type: z.string(),
  category: z.string(),
  label: z.string(),
  mandatory: z.boolean(),
  inApp: z.boolean(),
  email: z.boolean(),
  customized: z.boolean(),
});

export const preferencesResponseSchema = z.object({ preferences: z.array(preferenceSchema) });

export const updatePreferencesBodySchema = z.object({
  preferences: z
    .array(
      z
        .object({
          type: z.enum(NOTIFICATION_TYPE_LIST),
          inApp: z.boolean().optional(),
          email: z.boolean().optional(),
        })
        .refine((p) => p.inApp !== undefined || p.email !== undefined, 'Set inApp or email'),
    )
    .min(1)
    .max(50),
});
