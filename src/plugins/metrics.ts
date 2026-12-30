import { timingSafeEqual } from 'node:crypto';
import { Queue } from 'bullmq';
import fp from 'fastify-plugin';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import { env } from '../config/env.js';
import { QUEUE_NAMES, redisConnection } from '../infra/queue/queues.js'; // adjust if redisConnection lives elsewhere

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export default fp(
  async (app) => {
    const registry = new Registry();
    collectDefaultMetrics({ register: registry });

    const duration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [registry],
    });
    app.addHook('onResponse', async (request, reply) => {
      const route = request.routeOptions?.url ?? 'unmatched';
      duration
        .labels(request.method, route, String(reply.statusCode))
        .observe(reply.elapsedTime / 1000);
    });

    // Queue depth: the earliest sign of a stuck worker
    const queues = [QUEUE_NAMES.email, QUEUE_NAMES.maintenance, QUEUE_NAMES.reports].map(
      (name) => new Queue(name, { connection: redisConnection('producer') }),
    );
    new Gauge({
      name: 'queue_jobs',
      help: 'Jobs per queue and state',
      labelNames: ['queue', 'state'],
      registers: [registry],
      async collect() {
        for (const queue of queues) {
          const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
          for (const [state, count] of Object.entries(counts))
            this.labels(queue.name, state).set(count);
        }
      },
    });
    app.addHook('onClose', async () => {
      await Promise.all(queues.map((queue) => queue.close()));
    });

    app.get(
      '/metrics',
      { config: { rateLimit: false }, schema: { hide: true } },
      async (request, reply) => {
        const token = env.METRICS_TOKEN;
        if (!token)
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
        if (!same(request.headers.authorization ?? '', `Bearer ${token}`)) {
          return reply
            .status(401)
            .send({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
        }
        return reply.type(registry.contentType).send(await registry.metrics());
      },
    );
  },
  { name: 'metrics' },
);
