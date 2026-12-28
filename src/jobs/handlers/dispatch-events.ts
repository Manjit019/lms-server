import type { Redis } from 'ioredis';
import type { Notification, PrismaClient } from '../../generated/prisma/client.js';
import {
  EVENT_HANDLERS,
  type EventRow,
  type Intent,
} from '../../modules/notifications/notification-handlers.js';
import { definitionOf } from '../../modules/notifications/notification-types.js';
import { toNotificationView } from '../../modules/notifications/notification-view.js';
import type { Db } from '../../shared/db/tenant.js';
import type { JobLogger } from '../context.js';
import { PROJECTORS } from '../../modules/events/projectors.js';

export type DispatchDeps = { prisma: PrismaClient; redis: Redis; log: JobLogger };

const MAX_ATTEMPTS = 5;

type ClaimedEvent = {
  id: string;
  org_id: string | null;
  type: string;
  actor_id: string | null;
  payload: unknown;
  occurred_at: Date;
  attempts: number;
};

async function createNotifications(db: Db, intents: Intent[]) {
  if (intents.length === 0) return [];

  const preferences = await db.notificationPreference.findMany({
    where: { userId: { in: [...new Set(intents.map((i) => i.userId))] } },
  });

  const byUserAndType = new Map(preferences.map((p) => [`${p.userId}:${p.type}`, p]));

  const rows = intents.flatMap((intent) => {
    const definition = definitionOf(intent.type);
    const preference = byUserAndType.get(`${intent.userId}:${intent.type}`);
    const inApp = definition.mandatory || (preference?.inApp ?? definition.defaults.inApp);
    const email = definition.mandatory || (preference?.email ?? definition.defaults.email);
    if (!inApp && !email) return [];

    return [
      {
        userId: intent.userId,
        orgId: intent.orgId ?? null,
        type: intent.type,
        title: intent.title,
        body: intent.body,
        link: intent.link ?? null,
        dedupeKey: intent.dedupeKey,
        emailTo: intent.emailTo ?? null,
        deliverInApp: inApp,
        emailStatus: email ? ('PENDING' as const) : ('NONE' as const),
      },
    ];
  });

  if (rows.length === 0) return [];
  return db.notification.createManyAndReturn({ data: rows, skipDuplicates: true });
}

/**
 * Claims a batch of unprocessed events and turns them into notifications.
 * Returns how many events it looked at.
 */
export async function dispatchPendingEvents(deps: DispatchDeps, opts: { batchSize?: number } = {}) {
  const { prisma, redis, log } = deps;
  const batchSize = opts.batchSize ?? 50;
  const created: Notification[] = [];

  const handled = await prisma.$transaction(
    async (tx) => {
      const events = await tx.$queryRaw<ClaimedEvent[]>`
        SELECT id, org_id, type, actor_id, payload, occurred_at, attempts
        FROM domain_events
        WHERE processed_at IS NULL AND failed_at IS NULL AND available_at <= now()
        ORDER BY id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED`;

      for (const row of events) {
        const event: EventRow = {
          id: row.id,
          orgId: row.org_id,
          type: row.type,
          actorId: row.actor_id,
          payload: row.payload,
          occurredAt: row.occurred_at,
        };

        await tx.$executeRaw`SAVEPOINT event_handler`;
        try {
          await tx.$queryRaw`SELECT set_config('app.current_org', ${event.orgId ?? ''}, true)`;
          const intents = (await EVENT_HANDLERS[event.type]?.(tx, event)) ?? [];

          for (const projector of PROJECTORS[event.type] ?? []) await projector(tx, event);

          created.push(...(await createNotifications(tx, intents)));
          await tx.$executeRaw`RELEASE SAVEPOINT event_handler`;
          await tx.domainEvent.update({
            where: { id: event.id },
            data: { processedAt: new Date() },
          });
        } catch (err) {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT event_handler`;
          const attempts = row.attempts + 1;
          const dead = attempts >= MAX_ATTEMPTS;
          log.error(
            { err, eventId: event.id, type: event.type, attempts, dead },
            'Event handler failed',
          );
          await tx.domainEvent.update({
            where: { id: event.id },
            data: {
              attempts,
              lastError: (err instanceof Error ? err.message : String(err)).slice(0, 500),
              availableAt: new Date(Date.now() + attempts * attempts * 60_000),
              ...(dead && { failedAt: new Date() }),
            },
          });
        }
      }
      return events.length;
    },
    { timeout: 30_000 },
  );

  const live = created.filter((n) => n.deliverInApp);
  if (live.length > 0) {
    const pipeline = redis.pipeline();
    for (const n of live) {
      pipeline.publish(`notify:${n.userId}`, JSON.stringify(toNotificationView(n)));
    }
    await pipeline.exec().catch((err: unknown) => {
      log.warn({ err }, 'Failed to publish real-time notifications');
    });
  }

  return handled;
}
