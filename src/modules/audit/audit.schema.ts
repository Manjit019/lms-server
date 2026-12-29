import { z } from 'zod';
import { pageSchema, paginationQuerySchema } from '../../shared/pagination.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const auditQuerySchema = paginationQuerySchema.extend({
  action: z.string().trim().min(1).max(50).optional(), // matches by prefix, such as "member."
  actorId: z.string().uuid().optional(),
});

export const auditEntrySchema = z.object({
  id: z.string().uuid(),
  action: z.string(),
  actorId: z.string().uuid().nullable(),
  actorName: z.string().nullable(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export const auditPageSchema = pageSchema(auditEntrySchema);
export { orgIdParamsSchema };
