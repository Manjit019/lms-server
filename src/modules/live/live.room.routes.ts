import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { sessionParamsSchema } from './live.schema.js';
import { createLiveRoomService } from './live.room.service.js';
import {
  chatSchema,
  handSchema,
  mutedSchema,
  okSchema,
  participantParamsSchema,
  participantsSchema,
  pollBodySchema,
  pollListSchema,
  pollParamsSchema,
  pollSchema,
  removeBodySchema,
  voteBodySchema,
} from './live.room.schema.js';

export const liveRoomRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);
  const service = createLiveRoomService({
    prisma: app.prisma,
    livekit: app.livekit,
    redis: app.redis,
  });

  const base = { tags: ['live'], security: [{ bearerAuth: [] }] };
  const session = { ...base, params: sessionParamsSchema };
  const person = { ...base, params: participantParamsSchema };
  const canRead = app.requirePermission('org:read');
  const canHost = app.requirePermission('live:schedule');
  const path = '/live-sessions/:sessionId';
  const limited = { rateLimit: { max: 20, timeWindow: '1 minute' } };

  // Participants and hands

  app.get(
    `${path}/participants`,
    { preHandler: [canHost], schema: { ...session, response: { 200: participantsSchema } } },
    async (request) => service.participants(getTenant(request), request.params.sessionId),
  );

  app.put(
    `${path}/hand`,
    {
      preHandler: [canRead],
      config: limited,
      schema: { ...session, response: { 200: handSchema } },
    },
    async (request) => service.raiseHand(getTenant(request), request.params.sessionId),
  );

  app.delete(
    `${path}/hand`,
    {
      preHandler: [canRead],
      config: limited,
      schema: { ...session, response: { 200: handSchema } },
    },
    async (request) => service.lowerHand(getTenant(request), request.params.sessionId),
  );

  // Moderation

  app.post(
    `${path}/participants/:userId/promote`,
    { preHandler: [canHost], schema: { ...person, response: { 200: okSchema } } },
    async (request) =>
      service.promote(getTenant(request), request.params.sessionId, request.params.userId),
  );

  app.post(
    `${path}/participants/:userId/demote`,
    { preHandler: [canHost], schema: { ...person, response: { 200: okSchema } } },
    async (request) =>
      service.demote(getTenant(request), request.params.sessionId, request.params.userId),
  );

  app.post(
    `${path}/participants/:userId/mute`,
    { preHandler: [canHost], schema: { ...person, response: { 200: mutedSchema } } },
    async (request) =>
      service.mute(getTenant(request), request.params.sessionId, request.params.userId),
  );

  app.post(
    `${path}/participants/:userId/remove`,
    {
      preHandler: [canHost],
      schema: { ...person, body: removeBodySchema, response: { 200: okSchema } },
    },
    async (request) =>
      service.remove(
        getTenant(request),
        request.params.sessionId,
        request.params.userId,
        request.body.ban,
      ),
  );

  app.delete(
    `${path}/bans/:userId`,
    { preHandler: [canHost], schema: { ...person, response: { 200: okSchema } } },
    async (request) =>
      service.unban(getTenant(request), request.params.sessionId, request.params.userId),
  );

  app.post(
    `${path}/chat/lock`,
    { preHandler: [canHost], schema: { ...session, response: { 200: chatSchema } } },
    async (request) => service.setChat(getTenant(request), request.params.sessionId, false),
  );

  app.post(
    `${path}/chat/unlock`,
    { preHandler: [canHost], schema: { ...session, response: { 200: chatSchema } } },
    async (request) => service.setChat(getTenant(request), request.params.sessionId, true),
  );

  // Polls

  app.post(
    `${path}/polls`,
    {
      preHandler: [canHost],
      schema: { ...session, body: pollBodySchema, response: { 201: pollSchema } },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(await service.createPoll(getTenant(request), request.params.sessionId, request.body)),
  );

  app.get(
    `${path}/polls`,
    { preHandler: [canRead], schema: { ...session, response: { 200: pollListSchema } } },
    async (request) => service.listPolls(getTenant(request), request.params.sessionId),
  );

  app.put(
    `${path}/polls/:pollId/vote`,
    {
      preHandler: [canRead],
      config: limited,
      schema: {
        ...base,
        params: pollParamsSchema,
        body: voteBodySchema,
        response: { 200: pollSchema },
      },
    },
    async (request) =>
      service.vote(
        getTenant(request),
        request.params.sessionId,
        request.params.pollId,
        request.body.optionIndex,
      ),
  );

  app.post(
    `${path}/polls/:pollId/close`,
    {
      preHandler: [canHost],
      schema: { ...base, params: pollParamsSchema, response: { 200: pollSchema } },
    },
    async (request) =>
      service.closePoll(getTenant(request), request.params.sessionId, request.params.pollId),
  );
};
