import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { sessionParamsSchema } from './live.schema.js';
import {
  deletedSchema,
  lessonRecordingsParamsSchema,
  playbackSchema,
  recordingListSchema,
  recordingParamsSchema,
  recordingPatchSchema,
  recordingSchema,
} from './live.recording.schema.js';
import { createRecordingService } from './live.recording.service.js';

export const liveRecordingRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);
  const service = createRecordingService({
    prisma: app.prisma,
    livekit: app.livekit,
    storage: app.storage,
  });

  const base = { tags: ['live'], security: [{ bearerAuth: [] }] };
  const session = { ...base, params: sessionParamsSchema };
  const recording = { ...base, params: recordingParamsSchema };
  const canRead = app.requirePermission('org:read');
  const canHost = app.requirePermission('live:schedule');
  const path = '/live-sessions/:sessionId/recordings';

  app.post(
    path,
    {
      preHandler: [canHost],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { ...session, response: { 201: recordingSchema } },
    },
    async (request, reply) =>
      reply.status(201).send(await service.start(getTenant(request), request.params.sessionId)),
  );

  app.get(
    path,
    { preHandler: [canRead], schema: { ...session, response: { 200: recordingListSchema } } },
    async (request) => service.list(getTenant(request), request.params.sessionId),
  );

  app.post(
    `${path}/:recordingId/stop`,
    { preHandler: [canHost], schema: { ...recording, response: { 200: recordingSchema } } },
    async (request) =>
      service.stop(getTenant(request), request.params.sessionId, request.params.recordingId),
  );

  app.patch(
    `${path}/:recordingId`,
    {
      preHandler: [canHost],
      schema: { ...recording, body: recordingPatchSchema, response: { 200: recordingSchema } },
    },
    async (request) =>
      service.patch(
        getTenant(request),
        request.params.sessionId,
        request.params.recordingId,
        request.body,
      ),
  );

  app.get(
    `${path}/:recordingId/playback`,
    { preHandler: [canRead], schema: { ...recording, response: { 200: playbackSchema } } },
    async (request) =>
      service.playbackUrl(getTenant(request), request.params.sessionId, request.params.recordingId),
  );

  app.delete(
    `${path}/:recordingId`,
    { preHandler: [canHost], schema: { ...recording, response: { 200: deletedSchema } } },
    async (request) =>
      service.remove(getTenant(request), request.params.sessionId, request.params.recordingId),
  );

  app.get(
    '/courses/:courseId/lessons/:lessonId/recordings',
    {
      preHandler: [canRead],
      schema: {
        ...base,
        params: lessonRecordingsParamsSchema,
        response: { 200: recordingListSchema },
      },
    },
    async (request) =>
      service.forLesson(getTenant(request), request.params.courseId, request.params.lessonId),
  );
};
