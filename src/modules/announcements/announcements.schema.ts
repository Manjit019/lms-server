import { z } from 'zod';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import { paginationQuerySchema } from '../../shared/pagination.js';

export const announcementParamsSchema = orgIdParamsSchema.extend({
  announcementId: z.string().uuid(),
});

const title = z.string().trim().min(1).max(150);
const body = z.string().trim().min(1).max(10_000);
const ids = z.array(z.string().uuid()).max(20);

export const createAnnouncementBodySchema = z.object({
  title,
  body,
  urgent: z.boolean().optional(),
  pinned: z.boolean().optional(),
  expiresAt: z.string().datetime().optional(),
  courseIds: ids.optional(),
  groupIds: ids.optional(),
  publish: z.boolean().optional(),
});

export const updateAnnouncementBodySchema = z
  .object({
    title,
    body,
    urgent: z.boolean(),
    pinned: z.boolean(),
    expiresAt: z.string().datetime().nullable(),
    courseIds: ids,
    groupIds: ids,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field');

export const announcementSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  body: z.string(),
  urgent: z.boolean(),
  pinned: z.boolean(),
  publishedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  audience: z.object({
    type: z.enum(['ALL', 'TARGETED']),
    courses: z.array(z.object({ id: z.string().uuid(), title: z.string() })),
    groups: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
  }),
  read: z.boolean(),
});

export const feedSchema = z.object({
  pinned: z.array(announcementSchema),
  items: z.array(announcementSchema),
  nextCursor: z.string().nullable(),
});

export const announcementPageSchema = z.object({
  items: z.array(announcementSchema),
  nextCursor: z.string().nullable(),
});

export const unreadSchema = z.object({ count: z.number().int() });
export const listQuerySchema = paginationQuerySchema;

export { courseParamsSchema, orgIdParamsSchema };
