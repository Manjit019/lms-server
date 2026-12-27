import type { PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { requireContentAccess } from '../courses/courses.access.js';
import { recordEvent } from '../events/events.js';
import { requireModerator, requirePost, softDeletePost, type Ctx } from './discussions.shared.js';

const AUTO_HIDE_THRESHOLD = 3;

type Reason = 'SPAM' | 'HARASSMENT' | 'INAPPROPRIATE' | 'OFF_TOPIC' | 'OTHER';
type Status = 'OPEN' | 'RESOLVED' | 'DISMISSED';

export function createModerationService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  return {
    // Idempotent: reporting the same post twice counts once
    report(ctx: Ctx, postId: string, input: { reason: Reason; details?: string }) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        const courseId = post.thread.courseId;
        await requireContentAccess(db, ctx, courseId);
        if (post.deletedAt) throw new NotFoundError('Post not found');
        if (post.authorId === ctx.userId)
          throw new BadRequestError('You cannot report your own post');

        const existing = await db.contentReport.findUnique({
          where: { postId_reporterId: { postId, reporterId: ctx.userId } },
        });
        if (existing) return;

        const report = await db.contentReport.create({
          data: {
            orgId: ctx.orgId,
            postId,
            reporterId: ctx.userId,
            reason: input.reason,
            details: input.details ?? null,
          },
        });

        const open = await db.contentReport.count({ where: { postId, status: 'OPEN' } });
        if (open >= AUTO_HIDE_THRESHOLD && post.status === 'VISIBLE') {
          await db.post.update({
            where: { id: postId },
            data: { status: 'HIDDEN', autoHidden: true },
          });
        }
        await recordEvent(db, 'post.reported', {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          payload: { postId, courseId, reportId: report.id },
        });
      });
    },

    listReports(
      ctx: Ctx,
      courseId: string,
      query: { limit: number; cursor?: string; status: Status },
    ) {
      return run(ctx, async (db) => {
        await requireModerator(db, ctx, courseId);
        const rows = await db.contentReport.findMany({
          where: { status: query.status, post: { thread: { courseId } } },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: {
            post: { include: { author: { select: { id: true, name: true } } } },
            reporter: { include: { user: { select: { id: true, name: true } } } },
          },
        });
        const page = toPage(rows, query.limit);
        return {
          items: page.items.map((r) => ({
            id: r.id,
            reason: r.reason,
            details: r.details,
            status: r.status,
            createdAt: r.createdAt.toISOString(),
            reporter: r.reporter.user,
            post: {
              id: r.post.id,
              threadId: r.post.threadId,
              body: r.post.body,
              hidden: r.post.status === 'HIDDEN',
              deleted: r.post.deletedAt !== null,
              author: r.post.author,
            },
          })),
          nextCursor: page.nextCursor,
        };
      });
    },

    resolve(
      ctx: Ctx,
      courseId: string,
      reportId: string,
      input: { action: 'HIDE' | 'DELETE' | 'DISMISS'; note?: string },
    ) {
      return run(ctx, async (db) => {
        await requireModerator(db, ctx, courseId);
        const report = await db.contentReport.findFirst({
          where: { id: reportId, post: { thread: { courseId } } },
          include: { post: { include: { thread: true } } },
        });
        if (!report) throw new NotFoundError('Report not found');
        if (report.status !== 'OPEN') throw new ConflictError('This report was already handled');

        const handled = {
          resolvedById: ctx.userId,
          resolvedAt: new Date(),
          resolution: input.note ?? null,
        };
        const { post } = report;

        if (input.action === 'DISMISS') {
          await db.contentReport.update({
            where: { id: reportId },
            data: { status: 'DISMISSED', ...handled },
          });
          // A post that was only hidden automatically comes back once no reports are left open
          const stillOpen = await db.contentReport.count({
            where: { postId: post.id, status: 'OPEN' },
          });
          if (stillOpen === 0 && post.autoHidden && post.status === 'HIDDEN') {
            await db.post.update({
              where: { id: post.id },
              data: { status: 'VISIBLE', autoHidden: false },
            });
          }
          return;
        }

        if (input.action === 'HIDE') {
          await db.post.update({
            where: { id: post.id },
            data: { status: 'HIDDEN', autoHidden: false },
          });
        } else {
          await softDeletePost(db, post, post.thread.kind);
        }
        await db.contentReport.updateMany({
          where: { postId: post.id, status: 'OPEN' },
          data: { status: 'RESOLVED', ...handled },
        });
      });
    },

    hide(ctx: Ctx, postId: string) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        await requireModerator(db, ctx, post.thread.courseId);
        await db.post.update({
          where: { id: postId },
          data: { status: 'HIDDEN', autoHidden: false },
        });
      });
    },

    unhide(ctx: Ctx, postId: string) {
      return run(ctx, async (db) => {
        const post = await requirePost(db, postId);
        await requireModerator(db, ctx, post.thread.courseId);
        await db.post.update({
          where: { id: postId },
          data: { status: 'VISIBLE', autoHidden: false },
        });
      });
    },
  };
}
