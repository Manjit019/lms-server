import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { createLiveService } from './live.service.js';
import {
  attendanceSchema,
  courseParamsSchema,
  createSessionBodySchema,
  joinSchema,
  listQuerySchema,
  orgIdParamsSchema,
  sessionListSchema,
  sessionParamsSchema,
  sessionSchema,
  updateSessionBodySchema,
} from './live.schema.js';

export const liveRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);
  const service = createLiveService({ prisma: app.prisma, livekit: app.livekit, redis: app.redis });

  const security = [{ bearerAuth: [] }];
  const tags = ['live'];
  const canRead = app.requirePermission('org:read');
  const canSchedule = app.requirePermission('live:schedule');
  const org = { tags, security, params: orgIdParamsSchema };
  const course = { tags, security, params: courseParamsSchema };
  const session = { tags, security, params: sessionParamsSchema };

  app.post(
    '/courses/:courseId/live-sessions',
    {
      preHandler: [canSchedule],
      schema: { ...course, body: createSessionBodySchema, response: { 201: sessionSchema } },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(await service.create(getTenant(request), request.params.courseId, request.body)),
  );

  app.get(
    '/courses/:courseId/live-sessions',
    { preHandler: [canRead], schema: { ...course, response: { 200: sessionListSchema } } },
    async (request) => service.listForCourse(getTenant(request), request.params.courseId),
  );

  app.get(
    '/live-sessions',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: listQuerySchema, response: { 200: sessionListSchema } },
    },
    async (request) => service.listMine(getTenant(request), request.query),
  );

  app.get(
    '/live-sessions/:sessionId',
    { preHandler: [canRead], schema: { ...session, response: { 200: sessionSchema } } },
    async (request) => service.get(getTenant(request), request.params.sessionId),
  );

  app.patch(
    '/live-sessions/:sessionId',
    {
      preHandler: [canSchedule],
      schema: { ...session, body: updateSessionBodySchema, response: { 200: sessionSchema } },
    },
    async (request) => service.update(getTenant(request), request.params.sessionId, request.body),
  );

  app.post(
    '/live-sessions/:sessionId/cancel',
    { preHandler: [canSchedule], schema: { ...session, response: { 200: sessionSchema } } },
    async (request) => service.cancel(getTenant(request), request.params.sessionId),
  );

  app.post(
    '/live-sessions/:sessionId/join',
    {
      preHandler: [canRead],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { ...session, response: { 200: joinSchema } },
    },
    async (request) => service.join(getTenant(request), request.params.sessionId),
  );

  app.post(
    '/live-sessions/:sessionId/end',
    { preHandler: [canSchedule], schema: { ...session, response: { 200: sessionSchema } } },
    async (request) => service.end(getTenant(request), request.params.sessionId),
  );

  app.get(
    '/live-sessions/:sessionId/attendance',
    { preHandler: [canSchedule], schema: { ...session, response: { 200: attendanceSchema } } },
    async (request) => service.attendance(getTenant(request), request.params.sessionId),
  );
};
