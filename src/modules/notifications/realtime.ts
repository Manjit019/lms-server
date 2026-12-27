import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';

const NOTIFY = 'notify:';
const MESSAGE = 'message:';
const MAX_STREAMS_PER_USER = 5;

export type StreamEvent = { id?: string; event: string; data: string };
export type StreamClient = { send(event: StreamEvent): void; close(): void };
export type RealtimeHub = ReturnType<typeof createRealtimeHub>;

export function createRealtimeHub(redis: Redis, log: FastifyBaseLogger) {
  const subscriber = redis.duplicate();
  const clients = new Map<string, Set<StreamClient>>();

  subscriber.on('message', (channel, message) => {
    const isNotification = channel.startsWith(NOTIFY);
    const prefix = isNotification ? NOTIFY : MESSAGE;
    const set = clients.get(channel.slice(prefix.length));
    if (!set) return;

    let event: StreamEvent;
    try {
      if (isNotification) {
        event = {
          id: (JSON.parse(message) as { id: string }).id,
          event: 'notification',
          data: message,
        };
      } else {
        const envelope = JSON.parse(message) as { event: string; data: unknown };
        event = { event: envelope.event, data: JSON.stringify(envelope.data) };
      }
    } catch {
      return;
    }
    for (const client of set) client.send(event);
  });
  subscriber.on('error', (err) => log.error({ err }, 'Realtime subscriber error'));

  return {
    async add(userId: string, client: StreamClient) {
      let set = clients.get(userId);
      if (!set) {
        set = new Set();
        clients.set(userId, set);
        await subscriber.subscribe(NOTIFY + userId, MESSAGE + userId);
      }
      if (set.size >= MAX_STREAMS_PER_USER) {
        const oldest = set.values().next().value;
        if (oldest) {
          set.delete(oldest);
          oldest.close();
        }
      }
      set.add(client);
    },

    async remove(userId: string, client: StreamClient) {
      const set = clients.get(userId);
      if (!set) return;
      set.delete(client);
      if (set.size === 0) {
        clients.delete(userId);
        await subscriber.unsubscribe(NOTIFY + userId, MESSAGE + userId);
      }
    },

    async close() {
      for (const set of clients.values()) for (const client of set) client.close();
      clients.clear();
      subscriber.disconnect();
    },
  };
}
