import { z } from 'zod';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const groupParamsSchema = orgIdParamsSchema.extend({ groupId: z.string().uuid() });
export const groupMemberParamsSchema = groupParamsSchema.extend({ userId: z.string().uuid() });

const kind = z.enum(['DEPARTMENT', 'TEAM', 'CLASS']);
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens');

export const createGroupBodySchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug,
  kind: kind.default('TEAM'),
  description: z.string().trim().max(500).optional(),
});

export const updateGroupBodySchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    slug,
    kind,
    description: z.string().trim().max(500).nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field');

export const addMembersBodySchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(200),
});

export const listMembersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export const groupSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  kind: kind,
  description: z.string().nullable(),
  memberCount: z.number().int(),
});

export const groupMembersSchema = z.object({
  items: z.array(
    z.object({
      userId: z.string().uuid(),
      name: z.string(),
      email: z.string(),
      headline: z.string().nullable(),
      joinedAt: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
