import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { Message, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';
import { toPage } from '../../shared/pagination.js';
import { recordEvent } from '../events/events.js';
import { createPublisher } from './messages.realtime.js';
import { assertCanSend, assertMayStart, pairKey, type Ctx } from './messages.shared.js';

const conversationInclude = {
  participants: {
    include: {
      membership: {
        include: {
          user: { select: { id: true, name: true, headline: true, avatarKey: true } },
        },
      },
    },
  },
} satisfies Prisma.ConversationInclude;
type ConversationRow = Prisma.ConversationGetPayload<{ include: typeof conversationInclude }>;

const toMessage = (m: Message, viewerId: string, otherReadAt: Date | null) => ({
  id: m.id,
  conversationId: m.conversationId,
  senderId: m.senderId,
  mine: m.senderId === viewerId,
  body: m.deletedAt ? null : m.body,
  deleted: m.deletedAt !== null,
  createdAt: m.createdAt.toISOString(),
  read: m.senderId === viewerId && otherReadAt !== null && otherReadAt >= m.createdAt,
});

export function createMessagesService(deps: {
  prisma: PrismaClient;
  storage: StorageService;
  redis: Redis;
  log: FastifyBaseLogger;
}) {
  const { prisma, storage, redis, log } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);
  const publish = createPublisher(redis, log);

  async function requireParticipation(db: Db, ctx: Ctx, conversationId: string) {
    const participants = await db.conversationParticipant.findMany({ where: { conversationId } });
    const mine = participants.find((p) => p.userId === ctx.userId);
    if (!mine) throw new NotFoundError('Conversation not found');
    return { mine, other: participants.find((p) => p.userId !== ctx.userId) ?? null };
  }

  async function toConversations(db: Db, ctx: Ctx, rows: ConversationRow[]) {
    const lastIds = rows.flatMap((r) => (r.lastMessageId ? [r.lastMessageId] : []));
    const last =
      lastIds.length > 0 ? await db.message.findMany({ where: { id: { in: lastIds } } }) : [];
    const lastById = new Map(last.map((m) => [m.id, m]));

    const otherIds = rows.flatMap((r) =>
      r.participants.filter((p) => p.userId !== ctx.userId).map((p) => p.userId),
    );
    const blocks =
      otherIds.length > 0
        ? await db.userBlock.findMany({
            where: { blockerId: ctx.userId, blockedId: { in: otherIds } },
            select: { blockedId: true },
          })
        : [];
    const blocked = new Set(blocks.map((b) => b.blockedId));

    return Promise.all(
      rows.map(async (r) => {
        const mine = r.participants.find((p) => p.userId === ctx.userId);
        const other = r.participants.find((p) => p.userId !== ctx.userId);
        const lastMessage = r.lastMessageId ? lastById.get(r.lastMessageId) : undefined;
        return {
          id: r.id,
          other: other
            ? {
                userId: other.userId,
                name: other.membership.user.name,
                headline: other.membership.user.headline,
                avatarUrl: await signedImageUrl(storage, other.membership.user.avatarKey),
              }
            : null,
          lastMessage: lastMessage
            ? {
                id: lastMessage.id,
                senderId: lastMessage.senderId,
                body: lastMessage.deletedAt ? null : lastMessage.body,
                deleted: lastMessage.deletedAt !== null,
                createdAt: lastMessage.createdAt.toISOString(),
              }
            : null,
          lastMessageAt: r.lastMessageAt.toISOString(),
          unreadCount: mine?.unreadCount ?? 0,
          blockedByMe: other ? blocked.has(other.userId) : false,
        };
      }),
    );
  }

  /* Sends a message, updates unread counts, and prevents duplicates. */
  async function sendInTx(
    db: Db,
    ctx: Ctx,
    conversationId: string,
    recipientId: string,
    input: { body: string; clientId?: string },
  ) {
    if (input.clientId) {
      const earlier = await db.message.findFirst({
        where: { conversationId, senderId: ctx.userId, clientId: input.clientId },
      });
      if (earlier) return { message: earlier, duplicate: true, recipientUnread: 0 };
    }

    const message = await db.message.create({
      data: {
        orgId: ctx.orgId,
        conversationId,
        senderId: ctx.userId,
        body: input.body,
        clientId: input.clientId ?? null,
      },
    });
    await db.conversation.update({
      where: { id: conversationId },
      data: { lastMessageId: message.id, lastMessageAt: message.createdAt },
    });
    // The increment is atomic, so "this is their first unread message" is decided in the database
    const recipient = await db.conversationParticipant.update({
      where: { conversationId_userId: { conversationId, userId: recipientId } },
      data: { unreadCount: { increment: 1 } },
    });
    await db.conversationParticipant.update({
      where: { conversationId_userId: { conversationId, userId: ctx.userId } },
      data: { lastReadAt: new Date(), unreadCount: 0 },
    });

    await recordEvent(db, 'message.sent', {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      payload: {
        conversationId,
        messageId: message.id,
        recipientId,
        firstUnread: recipient.unreadCount === 1,
      },
    });
    return { message, duplicate: false, recipientUnread: recipient.unreadCount };
  }

  /* Broadcasts the committed message to both users' active connections. */
  async function announce(
    ctx: Ctx,
    conversationId: string,
    recipientId: string,
    message: Message,
    recipientUnread: number,
  ) {
    const payload = {
      id: message.id,
      senderId: ctx.userId,
      body: message.body,
      createdAt: message.createdAt.toISOString(),
    };
    await Promise.all([
      publish(recipientId, 'message', {
        conversationId,
        message: payload,
        unreadCount: recipientUnread,
      }),
      publish(ctx.userId, 'message', { conversationId, message: payload, unreadCount: 0 }),
    ]);
  }

  /* Retries on unique conflicts to handle concurrent duplicate sends. */
  async function retryOnConflict<T>(attempt: () => Promise<T>) {
    try {
      return await attempt();
    } catch (err) {
      if (isUniqueViolation(err)) return attempt();
      throw err;
    }
  }

  return {
    list(ctx: Ctx, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const rows = await db.conversation.findMany({
          where: { participants: { some: { userId: ctx.userId } } },
          orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: conversationInclude,
        });
        const page = toPage(rows, query.limit);
        return { items: await toConversations(db, ctx, page.items), nextCursor: page.nextCursor };
      });
    },

    // Finds or creates the conversation with someone and sends the first message
    async start(ctx: Ctx, input: { userId: string; body: string; clientId?: string }) {
      if (input.userId === ctx.userId) throw new BadRequestError('You cannot message yourself');

      const result = await retryOnConflict(() =>
        run(ctx, async (db) => {
          const settings = await assertCanSend(db, ctx, input.userId);
          const key = pairKey(ctx.userId, input.userId);

          let conversation = await db.conversation.findUnique({
            where: { orgId_pairKey: { orgId: ctx.orgId, pairKey: key } },
            include: { participants: true },
          });
          if (conversation) {
            if (!conversation.participants.some((p) => p.userId === input.userId)) {
              throw new AppError(
                409,
                'RECIPIENT_GONE',
                'That person is no longer in this organization',
              );
            }
          } else {
            await assertMayStart(db, ctx, input.userId, settings);
            const created = await db.conversation.create({
              data: { orgId: ctx.orgId, pairKey: key },
            });
            await db.conversationParticipant.createMany({
              data: [ctx.userId, input.userId].map((userId) => ({
                orgId: ctx.orgId,
                conversationId: created.id,
                userId,
              })),
            });
            conversation = { ...created, participants: [] };
          }

          const sent = await sendInTx(db, ctx, conversation.id, input.userId, input);
          const row = await db.conversation.findUniqueOrThrow({
            where: { id: conversation.id },
            include: conversationInclude,
          });
          const [view] = await toConversations(db, ctx, [row]);
          return { ...sent, conversationId: conversation.id, view };
        }),
      );

      if (!result.duplicate) {
        await announce(
          ctx,
          result.conversationId,
          input.userId,
          result.message,
          result.recipientUnread,
        );
      }
      return {
        duplicate: result.duplicate,
        conversation: result.view as NonNullable<typeof result.view>,
        message: toMessage(result.message, ctx.userId, null),
      };
    },

    async send(ctx: Ctx, conversationId: string, input: { body: string; clientId?: string }) {
      const result = await retryOnConflict(() =>
        run(ctx, async (db) => {
          const { other } = await requireParticipation(db, ctx, conversationId);
          if (!other) {
            throw new AppError(
              409,
              'RECIPIENT_GONE',
              'The other person is no longer in this organization',
            );
          }
          await assertCanSend(db, ctx, other.userId);
          const sent = await sendInTx(db, ctx, conversationId, other.userId, input);
          return { ...sent, recipientId: other.userId };
        }),
      );

      if (!result.duplicate) {
        await announce(
          ctx,
          conversationId,
          result.recipientId,
          result.message,
          result.recipientUnread,
        );
      }
      return { duplicate: result.duplicate, message: toMessage(result.message, ctx.userId, null) };
    },

    // Newest first
    messages(ctx: Ctx, conversationId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const { other } = await requireParticipation(db, ctx, conversationId);
        const rows = await db.message.findMany({
          where: { conversationId },
          orderBy: { id: 'desc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
        });
        const page = toPage(rows, query.limit);
        return {
          items: page.items.map((m) => toMessage(m, ctx.userId, other?.lastReadAt ?? null)),
          nextCursor: page.nextCursor,
        };
      });
    },

    async markRead(ctx: Ctx, conversationId: string) {
      const outcome = await run(ctx, async (db) => {
        const { mine, other } = await requireParticipation(db, ctx, conversationId);
        const readAt = new Date();
        await db.conversationParticipant.update({
          where: { conversationId_userId: { conversationId, userId: ctx.userId } },
          data: { lastReadAt: readAt, unreadCount: 0 },
        });
        return { hadUnread: mine.unreadCount > 0, otherId: other?.userId ?? null, readAt };
      });

      if (outcome.hadUnread && outcome.otherId) {
        await publish(outcome.otherId, 'read', {
          conversationId,
          userId: ctx.userId,
          readAt: outcome.readAt.toISOString(),
        });
      }
    },

    /* Broadcasts typing status to the other participant, throttled to once every 3 seconds. */
    async typing(ctx: Ctx, conversationId: string) {
      const otherId = await run(
        ctx,
        async (db) => (await requireParticipation(db, ctx, conversationId)).other?.userId ?? null,
      );
      if (!otherId) return;
      const first = await redis.set(`typing:${conversationId}:${ctx.userId}`, '1', 'EX', 3, 'NX');
      if (first) await publish(otherId, 'typing', { conversationId, userId: ctx.userId });
    },

    deleteMessage(ctx: Ctx, conversationId: string, messageId: string) {
      return run(ctx, async (db) => {
        await requireParticipation(db, ctx, conversationId);
        const message = await db.message.findFirst({ where: { id: messageId, conversationId } });
        if (!message) throw new NotFoundError('Message not found');
        if (message.senderId !== ctx.userId) {
          throw new ForbiddenError('You can only delete your own messages');
        }
        if (!message.deletedAt) {
          await db.message.update({ where: { id: messageId }, data: { deletedAt: new Date() } });
        }
      });
    },

    unreadCount(ctx: Ctx) {
      return run(ctx, async (db) => {
        const total = await db.conversationParticipant.aggregate({
          where: { userId: ctx.userId },
          _sum: { unreadCount: true },
        });
        return { count: total._sum.unreadCount ?? 0 };
      });
    },
  };
}
