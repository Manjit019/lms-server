import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

const uuid = z.string().uuid();

export const conversationParamsSchema = orgIdParamsSchema.extend({ conversationId: uuid });
export const messageParamsSchema = conversationParamsSchema.extend({ messageId: uuid });
export const blockParamsSchema = orgIdParamsSchema.extend({ userId: uuid });
export const reportParamsSchema = orgIdParamsSchema.extend({ reportId: uuid });

const body = z.string().trim().min(1).max(4000);
// Chosen by the sender's app (a random id per message)
const clientId = z.string().trim().min(1).max(64).optional();

export const startBodySchema = z.object({ userId: uuid, body, clientId });
export const sendBodySchema = z.object({ body, clientId });
export const reportBodySchema = z.object({
  reason: z.enum(['SPAM', 'HARASSMENT', 'INAPPROPRIATE', 'OFF_TOPIC', 'OTHER']),
  details: z.string().trim().max(500).optional(),
});
export const resolveBodySchema = z.object({
  action: z.enum(['DISMISS', 'UPHOLD']),
  note: z.string().trim().max(500).optional(),
  // With UPHOLD: also stop the sender from messaging until an administrator lifts it
  restrictSender: z.boolean().optional(),
});
export const restrictionBodySchema = z.object({ restricted: z.boolean() });

export const listQuerySchema = paginationQuerySchema;
export const reportsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']).default('OPEN'),
});

export const messageSchema = z.object({
  id: uuid,
  conversationId: uuid,
  senderId: uuid.nullable(),
  mine: z.boolean(),
  body: z.string().nullable(), // null once deleted
  deleted: z.boolean(),
  createdAt: z.string(),
  read: z.boolean(),
});

export const conversationSchema = z.object({
  id: uuid,
  other: z
    .object({
      userId: uuid,
      name: z.string(),
      headline: z.string().nullable(),
      avatarUrl: z.string().nullable(),
    })
    .nullable(),
  lastMessage: z
    .object({
      id: uuid,
      senderId: uuid.nullable(),
      body: z.string().nullable(),
      deleted: z.boolean(),
      createdAt: z.string(),
    })
    .nullable(),
  lastMessageAt: z.string(),
  unreadCount: z.number().int(),
  blockedByMe: z.boolean(),
});

export const conversationPageSchema = z.object({
  items: z.array(conversationSchema),
  nextCursor: z.string().nullable(),
});
export const messagePageSchema = z.object({
  items: z.array(messageSchema),
  nextCursor: z.string().nullable(),
});
export const startResponseSchema = z.object({
  conversation: conversationSchema,
  message: messageSchema,
});
export const unreadSchema = z.object({ count: z.number().int() });

export const blocksSchema = z.array(
  z.object({ userId: uuid, name: z.string(), blockedAt: z.string() }),
);

const person = z.object({ id: uuid, name: z.string() });
export const adminReportSchema = z.object({
  id: uuid,
  reason: z.enum(['SPAM', 'HARASSMENT', 'INAPPROPRIATE', 'OFF_TOPIC', 'OTHER']),
  details: z.string().nullable(),
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
  createdAt: z.string(),
  reporter: person,
  message: z.object({
    id: uuid,
    senderId: uuid.nullable(),
    senderName: z.string().nullable(),
    body: z.string(),
    createdAt: z.string(),
  }),
  context: z.array(
    z.object({
      senderId: uuid.nullable(),
      senderName: z.string().nullable(),
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export const adminReportPageSchema = z.object({
  items: z.array(adminReportSchema),
  nextCursor: z.string().nullable(),
});
