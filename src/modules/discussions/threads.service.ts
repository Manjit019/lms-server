import type { PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ForbiddenError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { requireContentAccess } from '../courses/courses.access.js';
import {
  createPostInTx,
  first,
  isModerator,
  requireModerator,
  requireThread,
  type Ctx,
} from './discussions.shared.js';
import { threadInclude, type Views } from './discussions.views.js';
import { postInclude } from './discussions.shared.js';

export function createThreadsService(deps: { prisma: PrismaClient; views: Views }) {
  const { prisma, views } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function viewerFor(db: Db, ctx: Ctx, courseId: string) {
    return { userId: ctx.userId, moderator: await isModerator(db, ctx, courseId) };
  }

  return {
    // Pinned threads come first (first page only), then by latest activity
    list(ctx: Ctx, courseId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        const viewer = await viewerFor(db, ctx, courseId);
        const base = { courseId, kind: 'DISCUSSION' as const, deletedAt: null };

        const pinned = query.cursor
          ? []
          : await db.thread.findMany({
              where: { ...base, pinned: true },
              orderBy: { lastPostAt: 'desc' },
              take: 10,
              include: threadInclude,
            });
        const rows = await db.thread.findMany({
          where: { ...base, pinned: false },
          orderBy: [{ lastPostAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: threadInclude,
        });
        const page = toPage(rows, query.limit);
        return {
          pinned: await views.threads(db, pinned, viewer),
          items: await views.threads(db, page.items, viewer),
          nextCursor: page.nextCursor,
        };
      });
    },

    create(
      ctx: Ctx,
      courseId: string,
      input: { title: string; body: string; mentions?: string[] },
    ) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        const created = await db.thread.create({
          data: {
            orgId: ctx.orgId,
            courseId,
            kind: 'DISCUSSION',
            title: input.title,
            authorId: ctx.userId,
          },
        });
        const post = await createPostInTx(
          db,
          ctx,
          { id: created.id, courseId, kind: 'DISCUSSION', locked: false },
          { body: input.body, mentions: input.mentions },
          true,
        );

        const viewer = await viewerFor(db, ctx, courseId);
        const row = await db.thread.findUniqueOrThrow({
          where: { id: created.id },
          include: threadInclude,
        });
        return {
          thread: first(await views.threads(db, [row], viewer)),
          post: first(await views.posts(db, [post], viewer)),
        };
      });
    },

    get(ctx: Ctx, threadId: string) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireContentAccess(db, ctx, thread.courseId);
        const viewer = await viewerFor(db, ctx, thread.courseId);

        const row = await db.thread.findUniqueOrThrow({
          where: { id: threadId },
          include: threadInclude,
        });
        const opening = await db.post.findFirst({
          where: { threadId, parentId: null },
          orderBy: { id: 'asc' },
          include: postInclude,
        });
        return {
          thread: first(await views.threads(db, [row], viewer)),
          post: opening ? first(await views.posts(db, [opening], viewer)) : null,
        };
      });
    },

    rename(ctx: Ctx, threadId: string, title: string) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireContentAccess(db, ctx, thread.courseId);
        if (thread.kind !== 'DISCUSSION')
          throw new BadRequestError('Lesson comments have no title');
        if (thread.authorId !== ctx.userId && !(await isModerator(db, ctx, thread.courseId))) {
          throw new ForbiddenError('You can only rename your own threads');
        }
        await db.thread.update({ where: { id: threadId }, data: { title } });
        const row = await db.thread.findUniqueOrThrow({
          where: { id: threadId },
          include: threadInclude,
        });
        return first(await views.threads(db, [row], await viewerFor(db, ctx, thread.courseId)));
      });
    },

    remove(ctx: Ctx, threadId: string) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireContentAccess(db, ctx, thread.courseId);
        if (thread.kind !== 'DISCUSSION') {
          throw new BadRequestError('Delete individual comments instead');
        }
        if (thread.authorId !== ctx.userId && !(await isModerator(db, ctx, thread.courseId))) {
          throw new ForbiddenError('You can only delete your own threads');
        }
        await db.thread.update({ where: { id: threadId }, data: { deletedAt: new Date() } });
      });
    },

    moderate(ctx: Ctx, threadId: string, input: { pinned?: boolean; locked?: boolean }) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireModerator(db, ctx, thread.courseId);
        await db.thread.update({ where: { id: threadId }, data: input });
      });
    },
  };
}
