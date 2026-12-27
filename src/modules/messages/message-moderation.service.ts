import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { recordEvent } from '../events/events.js';
import type { Ctx } from './messages.shared.js';

type Reason = 'SPAM' | 'HARASSMENT' | 'INAPPROPRIATE' | 'OFF_TOPIC' | 'OTHER';
type Status = 'OPEN' | 'RESOLVED' | 'DISMISSED';
type ContextEntry = { senderId: string | null; body: string; createdAt: string };

const CONTEXT_MESSAGES = 6; // the reported message and the five before it

export function createMessageModerationService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  return {
    // For a participant. Idempotent:
    report(
      ctx: Ctx,
      conversationId: string,
      messageId: string,
      input: { reason: Reason; details?: string },
    ) {
      return run(ctx, async (db) => {
        const participation = await db.conversationParticipant.findUnique({
          where: { conversationId_userId: { conversationId, userId: ctx.userId } },
        });
        if (!participation) throw new NotFoundError('Conversation not found');

        const message = await db.message.findFirst({ where: { id: messageId, conversationId } });
        if (!message) throw new NotFoundError('Message not found');
        if (message.senderId === ctx.userId) {
          throw new BadRequestError('You cannot report your own message');
        }

        const existing = await db.messageReport.findUnique({
          where: { messageId_reporterId: { messageId, reporterId: ctx.userId } },
        });
        if (existing) return;

        // A snapshot, so moderators see what was said even if it's deleted later
        const recent = await db.message.findMany({
          where: { conversationId, id: { lte: messageId } },
          orderBy: { id: 'desc' },
          take: CONTEXT_MESSAGES,
        });
        const context: ContextEntry[] = recent.reverse().map((m) => ({
          senderId: m.senderId,
          body: m.body,
          createdAt: m.createdAt.toISOString(),
        }));

        const report = await db.messageReport.create({
          data: {
            orgId: ctx.orgId,
            messageId,
            reporterId: ctx.userId,
            reason: input.reason,
            details: input.details ?? null,
            context: context as unknown as Prisma.InputJsonValue,
          },
        });
        await recordEvent(db, 'message.reported', {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          payload: { reportId: report.id },
        });
      });
    },

    // Administrators only
    listReports(ctx: Ctx, query: { limit: number; cursor?: string; status: Status }) {
      return run(ctx, async (db) => {
        const rows = await db.messageReport.findMany({
          where: { status: query.status },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: {
            message: true,
            reporter: { include: { user: { select: { id: true, name: true } } } },
          },
        });
        const page = toPage(rows, query.limit);

        const contexts = page.items.map((r) => r.context as unknown as ContextEntry[]);
        const senderIds = [
          ...new Set([
            ...page.items.flatMap((r) => (r.message.senderId ? [r.message.senderId] : [])),
            ...contexts.flatMap((c) => c.flatMap((e) => (e.senderId ? [e.senderId] : []))),
          ]),
        ];
        const users =
          senderIds.length > 0
            ? await db.user.findMany({
                where: { id: { in: senderIds } },
                select: { id: true, name: true },
              })
            : [];
        const nameOf = new Map(users.map((u) => [u.id, u.name]));
        const name = (id: string | null) => (id ? (nameOf.get(id) ?? null) : null);

        return {
          items: page.items.map((r, index) => ({
            id: r.id,
            reason: r.reason,
            details: r.details,
            status: r.status,
            createdAt: r.createdAt.toISOString(),
            reporter: r.reporter.user,
            message: {
              id: r.message.id,
              senderId: r.message.senderId,
              senderName: name(r.message.senderId),
              body: r.message.body,
              createdAt: r.message.createdAt.toISOString(),
            },
            context: (contexts[index] ?? []).map((e) => ({ ...e, senderName: name(e.senderId) })),
          })),
          nextCursor: page.nextCursor,
        };
      });
    },

    resolve(
      ctx: Ctx,
      reportId: string,
      input: { action: 'DISMISS' | 'UPHOLD'; note?: string; restrictSender?: boolean },
    ) {
      return run(ctx, async (db) => {
        const report = await db.messageReport.findUnique({
          where: { id: reportId },
          include: { message: true },
        });
        if (!report) throw new NotFoundError('Report not found');
        if (report.status !== 'OPEN') throw new ConflictError('This report was already handled');

        await db.messageReport.update({
          where: { id: reportId },
          data: {
            status: input.action === 'DISMISS' ? 'DISMISSED' : 'RESOLVED',
            resolution: input.note ?? null,
            resolvedById: ctx.userId,
            resolvedAt: new Date(),
          },
        });

        if (input.action === 'UPHOLD' && input.restrictSender && report.message.senderId) {
          await db.membership.update({
            where: { orgId_userId: { orgId: ctx.orgId, userId: report.message.senderId } },
            data: { messagingRestricted: true },
          });
        }
      });
    },

    setRestriction(ctx: Ctx, userId: string, restricted: boolean) {
      return run(ctx, async (db) => {
        const member = await db.membership.findUnique({
          where: { orgId_userId: { orgId: ctx.orgId, userId } },
          select: { userId: true },
        });
        if (!member) throw new NotFoundError('Person not found');
        await db.membership.update({
          where: { orgId_userId: { orgId: ctx.orgId, userId } },
          data: { messagingRestricted: restricted },
        });
      });
    },
  };
}
