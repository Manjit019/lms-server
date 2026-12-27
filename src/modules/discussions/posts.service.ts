import type { PrismaClient } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { requireContentAccess } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { recordEvent } from '../events/events.js';
import {
  assertMentionable,
  createPostInTx,
  first,
  isModerator,
  postInclude,
  requirePost,
  requireThread,
  softDeletePost,
  type Ctx,
} from './discussions.shared.js';
import type { Views } from './discussions.views.js';

export function createPostsService(deps: { prisma: PrismaClient; views: Views }) {
  const { prisma, views } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function viewerFor(db: Db, ctx: Ctx, courseId: string) {
    return { userId: ctx.userId, moderator: await isModerator(db, ctx, courseId) };
  }

  async function requireLesson(db: Db, courseId: string, lessonId: string) {
    if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
      throw new NotFoundError('Lesson not found');
    }
  }

  return {
    // The top-level posts of a thread (for a forum thread: just the opening post)
    listRoots(ctx: Ctx, threadId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireContentAccess(db, ctx, thread.courseId);
        const rows = await db.post.findMany({
          where: { threadId, parentId: null },
          orderBy: { id: thread.kind === 'LESSON' ? 'desc' : 'asc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: postInclude,
        });
        const page = toPage(rows, query.limit);
        return {
          items: await views.posts(db, page.items, await viewerFor(db, ctx, thread.courseId)),
          nextCursor: page.nextCursor,
        };
      });
    },

    // Direct replies to a post, oldest first. Nested replies are loaded the same way.
    listReplies(ctx: Ctx, postId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        await requireContentAccess(db, ctx, post.thread.courseId);
        const rows = await db.post.findMany({
          where: { parentId: postId },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: postInclude,
        });
        const page = toPage(rows, query.limit);
        return {
          items: await views.posts(db, page.items, await viewerFor(db, ctx, post.thread.courseId)),
          nextCursor: page.nextCursor,
        };
      });
    },

    reply(
      ctx: Ctx,
      threadId: string,
      input: { body: string; parentId?: string; mentions?: string[] },
    ) {
      return run(ctx, async (db) => {
        const thread = await requireThread(db, threadId);
        await requireContentAccess(db, ctx, thread.courseId);
        const post = await createPostInTx(db, ctx, thread, input);
        return first(await views.posts(db, [post], await viewerFor(db, ctx, thread.courseId)));
      });
    },

    edit(ctx: Ctx, postId: string, input: { body: string; mentions?: string[] }) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        const courseId = post.thread.courseId;
        await requireContentAccess(db, ctx, courseId);
        if (post.deletedAt) throw new NotFoundError('Post not found');
        if (post.authorId !== ctx.userId)
          throw new ForbiddenError('You can only edit your own posts');

        const mentions =
          input.mentions === undefined
            ? post.mentions
            : [...new Set(input.mentions)].filter((id) => id !== ctx.userId);
        await assertMentionable(db, ctx, courseId, mentions);
        // Only people who weren't mentioned before are told
        const added = mentions.filter((id) => !post.mentions.includes(id));

        const updated = await db.post.update({
          where: { id: postId },
          data: { body: input.body, mentions, editedAt: new Date() },
          include: postInclude,
        });
        if (added.length > 0) {
          await recordEvent(db, 'post.mentions_added', {
            orgId: ctx.orgId,
            actorId: ctx.userId,
            payload: { postId, threadId: post.threadId, courseId, mentionedUserIds: added },
          });
        }
        return first(await views.posts(db, [updated], await viewerFor(db, ctx, courseId)));
      });
    },

    remove(ctx: Ctx, postId: string) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        await requireContentAccess(db, ctx, post.thread.courseId);
        if (post.authorId !== ctx.userId && !(await isModerator(db, ctx, post.thread.courseId))) {
          throw new ForbiddenError('You can only delete your own posts');
        }
        if (post.deletedAt) return;
        await softDeletePost(db, post, post.thread.kind);
      });
    },

    react(ctx: Ctx, postId: string, reaction: string) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        await requireContentAccess(db, ctx, post.thread.courseId);
        if (post.deletedAt) throw new NotFoundError('Post not found');
        await db.postReaction.upsert({
          where: { postId_userId_reaction: { postId, userId: ctx.userId, reaction } },
          create: { orgId: ctx.orgId, postId, userId: ctx.userId, reaction },
          update: {},
        });
      });
    },

    unreact(ctx: Ctx, postId: string, reaction: string) {
      return run(ctx, async (db) => {
        await db.postReaction.deleteMany({ where: { postId, userId: ctx.userId, reaction } });
      });
    },

    // Lesson comments

    comments(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      query: { limit: number; cursor?: string },
    ) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        await requireLesson(db, courseId, lessonId);
        const link = await db.lessonThread.findUnique({ where: { lessonId } });
        if (!link) return { threadId: null, items: [], nextCursor: null };

        const rows = await db.post.findMany({
          where: { threadId: link.threadId, parentId: null },
          orderBy: { id: 'desc' }, // newest first
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: postInclude,
        });
        const page = toPage(rows, query.limit);
        return {
          threadId: link.threadId,
          items: await views.posts(db, page.items, await viewerFor(db, ctx, courseId)),
          nextCursor: page.nextCursor,
        };
      });
    },

    // The lesson's comment thread is created with its first comment
    async addComment(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      input: { body: string; mentions?: string[] },
    ) {
      const attempt = () =>
        run(ctx, async (db) => {
          await requireContentAccess(db, ctx, courseId);
          await requireLesson(db, courseId, lessonId);

          const link = await db.lessonThread.findUnique({ where: { lessonId } });
          let thread = link ? await requireThread(db, link.threadId) : null;
          if (!thread) {
            thread = await db.thread.create({
              data: { orgId: ctx.orgId, courseId, kind: 'LESSON' },
            });
            await db.lessonThread.create({
              data: { orgId: ctx.orgId, courseId, lessonId, threadId: thread.id },
            });
          }
          const post = await createPostInTx(db, ctx, thread, input);
          return first(await views.posts(db, [post], await viewerFor(db, ctx, courseId)));
        });

      try {
        return await attempt();
      } catch (err) {
        if (isUniqueViolation(err)) return attempt();
        throw err;
      }
    },

    // For @mention autocomplete: people who take or teach the course
    participants(ctx: Ctx, courseId: string, q: string) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        const rows = await db.membership.findMany({
          where: {
            orgId: ctx.orgId,
            user: { name: { startsWith: q, mode: 'insensitive' } },
            OR: [
              { enrollments: { some: { courseId, status: { not: 'DROPPED' } } } },
              { courseInstructors: { some: { courseId } } },
            ],
          },
          include: { user: { select: { id: true, name: true, headline: true } } },
          orderBy: { user: { name: 'asc' } },
          take: 10,
        });
        return rows.map((r) => ({
          userId: r.user.id,
          name: r.user.name,
          headline: r.user.headline,
        }));
      });
    },
  };
}
