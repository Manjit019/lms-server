import { Redis } from 'ioredis';
import { env } from './config/env.js';

// Used by Docker health checks
const target = process.argv[2];

async function check(): Promise<boolean> {
  if (target === 'api') {
    const response = await fetch(`http://127.0.0.1:${env.PORT}/health/ready`, {
      signal: AbortSignal.timeout(4000),
    });
    return response.ok;
  }
  if (target === 'worker') {
    const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    try {
      await redis.connect();
      const beat = Number(await redis.get('worker:heartbeat'));
      return Number.isFinite(beat) && Date.now() - beat < 60_000;
    } finally {
      redis.disconnect();
    }
  }
  return false;
}

check()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch(() => process.exit(1));
