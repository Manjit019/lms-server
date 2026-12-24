import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';

const CHANNEL_PREFIX = 'notify:';
const MAX_STREAMS_PER_USER = 5;

export type StreamClient = {
  send(event: { id: string; data: string }): void;
  close(): void;
};

export type RealtimeHub = ReturnType<typeof createRealtimeHub>;

export function createRealtimeHub(redis: Redis, log: FastifyBaseLogger) {
  const subscriber = redis.duplicate();
  const clients = new Map<string, Set<StreamClient>>();

  subscriber.on('message', (channel, message) => {
    const set = clients.get(channel.slice(CHANNEL_PREFIX.length));
    if (!set) return;

    let id: string;
    try {
      id = (JSON.parse(message) as { id: string }).id;
    } catch {
      return;
    }
    for (const client of set) client.send({ id, data: message });
  });
  subscriber.on('error', (err) => log.error({ err }, 'Realtime subscriber error'));

  return {
    async add(userId: string, client: StreamClient) {
      let set = clients.get(userId);
      if (!set) {
        set = new Set();
        clients.set(userId, set);
        await subscriber.subscribe(CHANNEL_PREFIX + userId);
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
        await subscriber.unsubscribe(CHANNEL_PREFIX + userId);
      }
    },

    async close() {
      for (const set of clients.values()) for (const client of set) client.close();
      clients.clear();
      subscriber.disconnect();
    },
  };
}
