import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { createGamificationService } from './gamification.service.js';
import {
  leaderboardQuerySchema,
  leaderboardSchema,
  meSchema,
  orgIdParamsSchema,
  privacyBodySchema,
  privacySchema,
} from './gamification.schema.js';

export const gamificationRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);
  const service = createGamificationService(app.prisma);
  const base = {
    tags: ['gamification'],
    security: [{ bearerAuth: [] }],
    params: orgIdParamsSchema,
  };
  const canRead = app.requirePermission('org:read');

  app.get(
    '/me/gamification',
    { preHandler: [canRead], schema: { ...base, response: { 200: meSchema } } },
    async (request) => service.me(getTenant(request)),
  );

  app.put(
    '/me/gamification/privacy',
    {
      preHandler: [canRead],
      schema: { ...base, body: privacyBodySchema, response: { 200: privacySchema } },
    },
    async (request) => service.setPrivacy(getTenant(request), request.body.showOnLeaderboards),
  );

  app.get(
    '/leaderboard',
    {
      preHandler: [canRead],
      schema: {
        ...base,
        querystring: leaderboardQuerySchema,
        response: { 200: leaderboardSchema },
      },
    },
    async (request) => service.leaderboard(getTenant(request), request.query),
  );
};
