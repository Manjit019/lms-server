import rateLimit from '@fastify/rate-limit';
import fp from 'fastify-plugin';
import { env } from '../config/env.js';
import { AppError } from '../shared/errors/app-error.js';

export default fp(
    async (app) => {
        if(!env.RATE_LIMIT_ENABLED) return;

        await app.register(rateLimit, {
          global: true,
          max: 100,
          timeWindow: "1 minute",
          redis: app.redis,
          nameSpace: "rl:",
          errorResponseBuilder: (_request, context) =>
            new AppError(
              429,
              "RATE_LIMITED",
              `Too many requests. Retry in ${context.after}.`,
            ),
        });
    },
    { name : 'rate-limit', dependencies : ['redis']},
);
