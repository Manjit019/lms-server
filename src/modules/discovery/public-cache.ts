import type { Redis } from 'ioredis';

/**
 * A tiny read-through cache for public responses. Failures never break a request:
 * if Redis is unavailable the data is simply loaded from the database.
 */
export function createPublicCache(redis: Redis) {
  return async function cached<T>(
    key: string,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const fullKey = `public:${key}`;
    const hit = await redis.get(fullKey).catch(() => null);
    if (hit) return JSON.parse(hit) as T;

    const value = await load();
    await redis.set(fullKey, JSON.stringify(value), 'EX', ttlSeconds).catch(() => undefined);
    return value;
  };
}
