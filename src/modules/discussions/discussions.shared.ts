import type { OrgRole, Prisma, ThreadKind } from '../../generated/prisma/client.js';
import { hasPermission, roleRank } from '../../shared/auth/permissions.js';
import type { Db } from '../../shared/db/tenant.js';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import { recordEvent } from '../events/events.js';

export type Ctx = { orgId: string; role: OrgRole; userId: string };
export type ThreadRef = { id: string; courseId: string; kind: ThreadKind; locked: boolean };

// Replies nest two levels deep; a reply to a second-level reply sits beside it
const MAX_DEPTH = 2;

export const postInclude = {
  author: { select: { id: true, name: true, avatarKey: true } },
} satisfies Prisma.PostInclude;
export type PostRow = Prisma.PostGetPayload<{ include: typeof postInclude }>;

export function first<T>(items: T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('Expected at least one item');
  return item;
}

export async function isModerator(db: Db, ctx: Ctx, courseId: string) {
  if (roleRank[ctx.role] >= roleRank.ADMIN) return true;
  if (!hasPermission(ctx.role, 'discussions:moderate')) return false;
  const teaches = await db.courseInstructor.findUnique({
    where: { courseId_userId: { courseId, userId: ctx.userId } },
  });
  return teaches !== null;
}

export async function requireModerator(db: Db, ctx: Ctx, courseId: string) {
  if (!(await isModerator(db, ctx, courseId))) {
    throw new ForbiddenError('Only moderators of this course can do that');
  }
}

export async function requireThread(db: Db, threadId: string) {
  const thread = await db.thread.findFirst({ where: { id: threadId, deletedAt: null } });
  if (!thread) throw new NotFoundError('Thread not found');
  return thread;
}

export async function requirePost(db: Db, postId: string) {
  const post = await db.post.findUnique({ where: { id: postId }, include: { thread: true } });
  if (!post || post.thread.deletedAt) throw new NotFoundError('Post not found');
  return post;
}

// Only people who take or teach the course can be mentioned
export async function assertMentionable(db: Db, ctx: Ctx, courseId: string, userIds: string[]) {
  if (userIds.length === 0) return;
  const found = await db.membership.count({
    where: {
      orgId: ctx.orgId,
      userId: { in: userIds },
      OR: [
        { enrollments: { some: { courseId, status: { not: 'DROPPED' } } } },
        { courseInstructors: { some: { courseId } } },
      ],
    },
  });
  if (found !== userIds.length) {
    throw new BadRequestError('You can only mention people who take or teach this course');
  }
}

export async function createPostInTx(
  db: Db,
  ctx: Ctx,
  thread: ThreadRef,
  input: { body: string; parentId?: string | null; mentions?: string[] },
  isOpening = false,
) {
  if (thread.locked && !(await isModerator(db, ctx, thread.courseId))) {
    throw new AppError(403, 'THREAD_LOCKED', 'This thread is locked');
  }
  const mentions = [...new Set(input.mentions ?? [])].filter((id) => id !== ctx.userId);
  await assertMentionable(db, ctx, thread.courseId, mentions);

  const parentSelect = {
    id: true,
    depth: true,
    authorId: true,
    parentId: true,
    deletedAt: true,
  } as const;
  let parent = null;
  if (input.parentId) {
    parent = await db.post.findFirst({
      where: { id: input.parentId, threadId: thread.id },
      select: parentSelect,
    });
    if (!parent) throw new NotFoundError('Post not found');
    if (parent.deletedAt) throw new ConflictError('You cannot reply to a deleted post');
  } else if (!isOpening && thread.kind === 'DISCUSSION') {
    // In a forum thread, a plain reply answers the opening post
    parent = await db.post.findFirst({
      where: { threadId: thread.id, parentId: null },
      orderBy: { id: 'asc' },
      select: parentSelect,
    });
  }

  const attachTo = parent ? (parent.depth >= MAX_DEPTH ? parent.parentId : parent.id) : null;
  const depth = parent ? Math.min(parent.depth + 1, MAX_DEPTH) : 0;

  const post = await db.post.create({
    data: {
      orgId: ctx.orgId,
      threadId: thread.id,
      parentId: attachTo,
      depth,
      authorId: ctx.userId,
      body: input.body,
      mentions,
    },
    include: postInclude,
  });
  await db.thread.update({
    where: { id: thread.id },
    data: { postCount: { increment: 1 }, lastPostAt: new Date() },
  });
  if (attachTo) {
    await db.post.update({ where: { id: attachTo }, data: { replyCount: { increment: 1 } } });
  }

  await recordEvent(db, 'post.created', {
    orgId: ctx.orgId,
    actorId: ctx.userId,
    payload: {
      postId: post.id,
      threadId: thread.id,
      courseId: thread.courseId,
      isOpening,
      repliedToUserId: parent?.authorId ?? null,
      mentionedUserIds: mentions,
    },
  });
  return post;
}

// Deleting keeps the row (the conversation around it still makes sense).
// Deleting a forum thread's opening post removes the whole thread from view.
export async function softDeletePost(
  db: Db,
  post: { id: string; threadId: string; parentId: string | null },
  kind: ThreadKind,
) {
  const now = new Date();
  await db.post.update({ where: { id: post.id }, data: { deletedAt: now } });
  if (post.parentId === null && kind === 'DISCUSSION') {
    await db.thread.update({ where: { id: post.threadId }, data: { deletedAt: now } });
  }
}
