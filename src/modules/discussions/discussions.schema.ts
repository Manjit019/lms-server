import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { lessonParamsSchema } from '../curriculum/curriculum.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const REACTIONS = ['like', 'love', 'insightful', 'celebrate', 'curious'] as const;
const uuid = z.string().uuid();

export const threadParamsSchema = orgIdParamsSchema.extend({ threadId: uuid });
export const postParamsSchema = orgIdParamsSchema.extend({ postId: uuid });
export const reactionParamsSchema = postParamsSchema.extend({ reaction: z.enum(REACTIONS) });
export const reportParamsSchema = courseParamsSchema.extend({ reportId: uuid });

const body = z.string().trim().min(1).max(10_000);
const mentions = z.array(uuid).max(10).optional();
const nonEmpty = (value: object) => Object.keys(value).length > 0;

export const createThreadBodySchema = z.object({
  title: z.string().trim().min(3).max(150),
  body,
  mentions,
});
export const renameThreadBodySchema = z.object({ title: z.string().trim().min(3).max(150) });
export const moderateThreadBodySchema = z
  .object({ pinned: z.boolean(), locked: z.boolean() })
  .partial()
  .refine(nonEmpty, 'Provide pinned, locked or both');

export const createPostBodySchema = z.object({ body, parentId: uuid.optional(), mentions });
export const editPostBodySchema = z.object({ body, mentions });

export const reportBodySchema = z.object({
  reason: z.enum(['SPAM', 'HARASSMENT', 'INAPPROPRIATE', 'OFF_TOPIC', 'OTHER']),
  details: z.string().trim().max(500).optional(),
});
export const resolveBodySchema = z.object({
  action: z.enum(['HIDE', 'DELETE', 'DISMISS']),
  note: z.string().trim().max(500).optional(),
});

export const listQuerySchema = paginationQuerySchema;
export const reportsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']).default('OPEN'),
});
export const participantsQuerySchema = z.object({ q: z.string().trim().min(1).max(50) });

// Responses

const person = z.object({ id: uuid, name: z.string() });

export const postSchema = z.object({
  id: uuid,
  threadId: uuid,
  parentId: uuid.nullable(),
  depth: z.number().int(),
  // null when the post is deleted, or hidden from this viewer
  body: z.string().nullable(),
  deleted: z.boolean(),
  hidden: z.boolean(),
  author: person.extend({ avatarUrl: z.string().nullable() }).nullable(),
  mentions: z.array(z.object({ userId: uuid, name: z.string() })),
  reactions: z.array(
    z.object({ reaction: z.enum(REACTIONS), count: z.number().int(), mine: z.boolean() }),
  ),
  replyCount: z.number().int(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  mine: z.boolean(),
});
export const postPageSchema = z.object({
  items: z.array(postSchema),
  nextCursor: z.string().nullable(),
});

export const threadSchema = z.object({
  id: uuid,
  courseId: uuid,
  title: z.string().nullable(),
  pinned: z.boolean(),
  locked: z.boolean(),
  author: person.nullable(),
  replyCount: z.number().int(),
  lastPostAt: z.string(),
  createdAt: z.string(),
  snippet: z.string().nullable(),
  mine: z.boolean(),
});
export const threadListSchema = z.object({
  pinned: z.array(threadSchema),
  items: z.array(threadSchema),
  nextCursor: z.string().nullable(),
});
export const threadDetailSchema = z.object({ thread: threadSchema, post: postSchema.nullable() });

export const commentsSchema = z.object({
  threadId: uuid.nullable(),
  items: z.array(postSchema),
  nextCursor: z.string().nullable(),
});

export const participantsSchema = z.array(
  z.object({ userId: uuid, name: z.string(), headline: z.string().nullable() }),
);

export const reportSchema = z.object({
  id: uuid,
  reason: z.enum(['SPAM', 'HARASSMENT', 'INAPPROPRIATE', 'OFF_TOPIC', 'OTHER']),
  details: z.string().nullable(),
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
  createdAt: z.string(),
  reporter: person,
  post: z.object({
    id: uuid,
    threadId: uuid,
    body: z.string(),
    hidden: z.boolean(),
    deleted: z.boolean(),
    author: person.nullable(),
  }),
});
export const reportPageSchema = z.object({
  items: z.array(reportSchema),
  nextCursor: z.string().nullable(),
});

export { courseParamsSchema, lessonParamsSchema, orgIdParamsSchema };
