import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';

export type MessagingEvent = 'message' | 'read' | 'typing';

export function createPublisher(redis: Redis, log: FastifyBaseLogger) {
  return async (userId: string, event: MessagingEvent, data: object) => {
    try {
      await redis.publish(`message:${userId}`, JSON.stringify({ event, data }));
    } catch (err) {
      log.warn({ err, userId, event }, 'Failed to publish a messaging event');
    }
  };
}

export type Publisher = ReturnType<typeof createPublisher>;
