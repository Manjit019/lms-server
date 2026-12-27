import type { FastifyReply, FastifyRequest } from 'fastify';

import { z } from 'zod';
import type { StreamClient } from './realtime.js';
import { toNotificationView } from './notification-view.js';

type Notification = Parameters<typeof toNotificationView>[0];

type NotificationStreamOptions = {
  userId: string;
  request: FastifyRequest;
  reply: FastifyReply;

  realtime: {
    add: (userId: string, client: StreamClient) => Promise<void>;
    remove: (userId: string, client: StreamClient) => Promise<void>;
  };

  listSince: (userId: string, id: string) => Promise<Notification[]>;
};

export async function handleNotificationStream({
  userId,
  request,
  reply,
  realtime,
  listSince,
}: NotificationStreamOptions): Promise<void> {
  const res = reply.raw;

  reply.hijack();

  let closed = false;
  let registered = false;

  let heartbeat: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;

  const cleanup = async () => {
    if (closed) return;

    closed = true;

    if (heartbeat) clearInterval(heartbeat);
    if (expiry) clearTimeout(expiry);

    if (registered) {
      registered = false;
      await realtime.remove(userId, client);
    }

    if (!res.writableEnded) {
      res.end();
    }
  };

  const client: StreamClient = {
    send: ({ id, event, data }) => {
      if (closed || res.destroyed || !res.writable) return;

      res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${data}\n\n`);
    },

    close: () => {
      void cleanup();
    },
  };

  res.on('close', () => void cleanup());
  res.on('error', () => void cleanup());

  try {
    res.statusCode = 200;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    res.flushHeaders();
    res.write('retry: 3000\n\n');

    heartbeat = setInterval(() => {
      if (!closed && !res.destroyed && res.writable) {
        res.write(': ping\n\n');
      }
    }, 25_000);

    const exp = (request.user as { exp?: number }).exp;

    const msUntilExpiry = exp ? exp * 1000 - Date.now() : 10 * 60_000;

    expiry = setTimeout(() => void cleanup(), Math.max(1000, msUntilExpiry));

    await realtime.add(userId, client);
    registered = true;

    if (closed) return;

    const lastEventId = request.headers['last-event-id'];

    if (typeof lastEventId === 'string' && z.string().uuid().safeParse(lastEventId).success) {
      const notifications = await listSince(userId, lastEventId);

      if (closed) return;

      for (const notification of notifications) {
        if (closed) break;

        client.send({
          id: notification.id,
          event: 'notification',
          data: JSON.stringify(toNotificationView(notification)),
        });
      }
    }
  } catch (err) {
    request.log.error({ err, userId }, 'SSE connection failed');

    await cleanup();
  }
}
