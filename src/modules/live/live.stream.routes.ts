import type { FastifyPluginAsync } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { sessionParamsSchema } from './live.schema.js';
import {
  guestParamsSchema,
  okSchema,
  streamSchema,
  viewerParamsSchema,
  watchSchema,
} from './live.stream.schema.js';
import { createStreamService } from './live.stream.service.js';

export const liveStreamRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);
  const service = createStreamService({
    prisma: app.prisma,
    livekit: app.livekit,
    storage: app.storage,
    redis: app.redis,
  });

  const base = { tags: ['live'], security: [{ bearerAuth: [] }] };
  const session = { ...base, params: sessionParamsSchema };
  const canRead = app.requirePermission('org:read');
  const canHost = app.requirePermission('live:schedule');
  const path = '/live-sessions/:sessionId';

  app.post(
    `${path}/stream/start`,
    {
      preHandler: [canHost],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { ...session, response: { 200: streamSchema } },
    },
    async (request) => service.start(getTenant(request), request.params.sessionId),
  );

  app.post(
    `${path}/stream/stop`,
    { preHandler: [canHost], schema: { ...session, response: { 200: streamSchema } } },
    async (request) => service.stop(getTenant(request), request.params.sessionId),
  );

  app.get(
    `${path}/stream`,
    { preHandler: [canRead], schema: { ...session, response: { 200: streamSchema } } },
    async (request) => service.status(getTenant(request), request.params.sessionId),
  );

  app.post(
    `${path}/stream/watch`,
    {
      preHandler: [canRead],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { ...session, response: { 200: watchSchema } },
    },
    async (request) => service.watch(getTenant(request), request.params.sessionId),
  );

  app.put(
    `${path}/guests/:userId`,
    {
      preHandler: [canHost],
      schema: { ...base, params: guestParamsSchema, response: { 200: okSchema } },
    },
    async (request) =>
      service.addGuest(getTenant(request), request.params.sessionId, request.params.userId),
  );

  app.delete(
    `${path}/guests/:userId`,
    {
      preHandler: [canHost],
      schema: { ...base, params: guestParamsSchema, response: { 200: okSchema } },
    },
    async (request) =>
      service.removeGuest(getTenant(request), request.params.sessionId, request.params.userId),
  );
};

export const liveStreamPublicRoutes: FastifyPluginAsync = async (app) => {
  const service = createStreamService({
    prisma: app.prisma,
    livekit: app.livekit,
    storage: app.storage,
    redis: app.redis,
  });

  app.get(
    '/live-stream/:token/playlist.m3u8',
    {
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: { hide: true },
    },
    async (request, reply) => {
      const { token } = viewerParamsSchema.parse(request.params);
      const playlist = await service.playlist(token);
      return reply
        .header('Cache-Control', 'no-store')
        .type('application/vnd.apple.mpegurl')
        .send(playlist);
    },
  );
};
