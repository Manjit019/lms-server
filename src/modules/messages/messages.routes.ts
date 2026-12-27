import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { getTenant } from '../../plugins/tenant.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import { createBlocksService } from './blocks.service.js';
import { createMessageModerationService } from './message-moderation.service.js';
import {
  adminReportPageSchema,
  blockParamsSchema,
  blocksSchema,
  conversationPageSchema,
  conversationParamsSchema,
  listQuerySchema,
  messageParamsSchema,
  messagePageSchema,
  messageSchema,
  reportBodySchema,
  reportParamsSchema,
  reportsQuerySchema,
  resolveBodySchema,
  restrictionBodySchema,
  sendBodySchema,
  startBodySchema,
  startResponseSchema,
  unreadSchema,
} from './messages.schema.js';
import { createMessagesService } from './messages.service.js';

export const messageRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const messages = createMessagesService({
    prisma: app.prisma,
    storage: app.storage,
    redis: app.redis,
    log: app.log,
  });
  const blocks = createBlocksService(app.prisma);
  const moderation = createMessageModerationService(app.prisma);

  const security = [{ bearerAuth: [] }];
  const tags = ['direct messages'];
  const canRead = app.requirePermission('org:read');
  const canModerate = app.requirePermission('messages:moderate');
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

  const org = { tags, security, params: orgIdParamsSchema };
  const conversation = { tags, security, params: conversationParamsSchema };

  // Conversations

  app.get(
    '/conversations',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: listQuerySchema, response: { 200: conversationPageSchema } },
    },
    async (request) => messages.list(getTenant(request), request.query),
  );

  app.post(
    '/conversations',
    {
      preHandler: [canRead],
      config: limit(10),
      schema: {
        ...org,
        body: startBodySchema,
        response: { 200: startResponseSchema, 201: startResponseSchema },
      },
    },
    async (request, reply) => {
      const { duplicate, ...result } = await messages.start(getTenant(request), request.body);
      return reply.status(duplicate ? 200 : 201).send(result);
    },
  );

  app.get(
    '/me/messages/unread-count',
    { preHandler: [canRead], schema: { ...org, response: { 200: unreadSchema } } },
    async (request) => messages.unreadCount(getTenant(request)),
  );

  // Messages

  app.get(
    '/conversations/:conversationId/messages',
    {
      preHandler: [canRead],
      schema: {
        ...conversation,
        querystring: listQuerySchema,
        response: { 200: messagePageSchema },
      },
    },
    async (request) =>
      messages.messages(getTenant(request), request.params.conversationId, request.query),
  );

  app.post(
    '/conversations/:conversationId/messages',
    {
      preHandler: [canRead],
      config: limit(30),
      schema: {
        ...conversation,
        body: sendBodySchema,
        response: { 200: messageSchema, 201: messageSchema },
      },
    },
    async (request, reply) => {
      const { duplicate, message } = await messages.send(
        getTenant(request),
        request.params.conversationId,
        request.body,
      );
      return reply.status(duplicate ? 200 : 201).send(message);
    },
  );

  app.post(
    '/conversations/:conversationId/read',
    { preHandler: [canRead], schema: conversation },
    async (request, reply) => {
      await messages.markRead(getTenant(request), request.params.conversationId);
      return reply.status(204).send();
    },
  );

  app.post(
    '/conversations/:conversationId/typing',
    { preHandler: [canRead], config: limit(40), schema: conversation },
    async (request, reply) => {
      await messages.typing(getTenant(request), request.params.conversationId);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/conversations/:conversationId/messages/:messageId',
    {
      preHandler: [canRead],
      schema: { tags, security, params: messageParamsSchema },
    },
    async (request, reply) => {
      await messages.deleteMessage(
        getTenant(request),
        request.params.conversationId,
        request.params.messageId,
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/conversations/:conversationId/messages/:messageId/report',
    {
      preHandler: [canRead],
      config: limit(10),
      schema: { tags, security, params: messageParamsSchema, body: reportBodySchema },
    },
    async (request, reply) => {
      await moderation.report(
        getTenant(request),
        request.params.conversationId,
        request.params.messageId,
        request.body,
      );
      return reply.status(204).send();
    },
  );

  // Blocking

  app.get(
    '/me/blocks',
    { preHandler: [canRead], schema: { ...org, response: { 200: blocksSchema } } },
    async (request) => blocks.list(getTenant(request)),
  );

  app.put(
    '/me/blocks/:userId',
    { preHandler: [canRead], schema: { tags, security, params: blockParamsSchema } },
    async (request, reply) => {
      await blocks.block(getTenant(request), request.params.userId);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/me/blocks/:userId',
    { preHandler: [canRead], schema: { tags, security, params: blockParamsSchema } },
    async (request, reply) => {
      await blocks.unblock(getTenant(request), request.params.userId);
      return reply.status(204).send();
    },
  );

  // Administrators: reports and restrictions

  app.get(
    '/message-reports',
    {
      preHandler: [canModerate],
      schema: { ...org, querystring: reportsQuerySchema, response: { 200: adminReportPageSchema } },
    },
    async (request) => moderation.listReports(getTenant(request), request.query),
  );

  app.post(
    '/message-reports/:reportId/resolve',
    {
      preHandler: [canModerate],
      schema: { tags, security, params: reportParamsSchema, body: resolveBodySchema },
    },
    async (request, reply) => {
      await moderation.resolve(getTenant(request), request.params.reportId, request.body);
      return reply.status(204).send();
    },
  );

  app.put(
    '/members/:userId/messaging',
    {
      preHandler: [canModerate],
      schema: { tags, security, params: blockParamsSchema, body: restrictionBodySchema },
    },
    async (request, reply) => {
      await moderation.setRestriction(
        getTenant(request),
        request.params.userId,
        request.body.restricted,
      );
      return reply.status(204).send();
    },
  );
};
