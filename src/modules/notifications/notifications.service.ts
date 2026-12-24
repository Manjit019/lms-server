import type { PrismaClient } from '../../generated/prisma/client.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import {
  definitionOf,
  NOTIFICATION_TYPE_LIST,
  type NotificationType,
} from './notification-types.js';
import { toNotificationView } from './notification-view.js';

export function createNotificationsService(prisma: PrismaClient) {
  async function getPreferences(userId: string) {
    const stored = await prisma.notificationPreference.findMany({ where: { userId } });
    const byType = new Map(stored.map((p) => [p.type, p]));

    return NOTIFICATION_TYPE_LIST.map((type) => {
      const definition = definitionOf(type);
      const preference = byType.get(type);
      return {
        type,
        category: definition.category,
        label: definition.label,
        mandatory: definition.mandatory,
        inApp: definition.mandatory || (preference?.inApp ?? definition.defaults.inApp),
        email: definition.mandatory || (preference?.email ?? definition.defaults.email),
        customized: !definition.mandatory && preference !== undefined,
      };
    });
  }

  return {
    async list(userId: string, query: { limit: number; cursor?: string; unreadOnly: boolean }) {
      const rows = await prisma.notification.findMany({
        where: { userId, deliverInApp: true, ...(query.unreadOnly && { readAt: null }) },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
      });
      const page = toPage(rows, query.limit);
      return { items: page.items.map(toNotificationView), nextCursor: page.nextCursor };
    },

    async unreadCount(userId: string) {
      const count = await prisma.notification.count({
        where: { userId, deliverInApp: true, readAt: null },
      });
      return { count };
    },

    async markRead(userId: string, id: string) {
      const { count } = await prisma.notification.updateMany({
        where: { id, userId, deliverInApp: true, readAt: null },
        data: { readAt: new Date() },
      });
      if (count === 0) {
        const exists = await prisma.notification.findFirst({
          where: { id, userId, deliverInApp: true },
          select: { id: true },
        });
        if (!exists) throw new NotFoundError('Notification not found');
      }
    },

    async markAllRead(userId: string) {
      await prisma.notification.updateMany({
        where: { userId, deliverInApp: true, readAt: null },
        data: { readAt: new Date() },
      });
    },

    listSince(userId: string, afterId: string) {
      return prisma.notification.findMany({
        where: { userId, deliverInApp: true, id: { gt: afterId } },
        orderBy: { id: 'asc' },
        take: 100,
      });
    },

    async getPreferences(userId: string) {
      return { preferences: await getPreferences(userId) };
    },

    async updatePreferences(
      userId: string,
      changes: { type: NotificationType; inApp?: boolean; email?: boolean }[],
    ) {
      for (const change of changes) {
        const definition = definitionOf(change.type);
        if (definition.mandatory) {
          throw new BadRequestError(`"${definition.label}" notifications can't be turned off`);
        }
      }

      await prisma.$transaction(
        changes.map((c) =>
          prisma.notificationPreference.upsert({
            where: { userId_type: { userId, type: c.type } },
            create: { userId, type: c.type, inApp: c.inApp ?? null, email: c.email ?? null },
            update: {
              ...(c.inApp !== undefined && { inApp: c.inApp }),
              ...(c.email !== undefined && { email: c.email }),
            },
          }),
        ),
      );
      return { preferences: await getPreferences(userId) };
    },
  };
}
