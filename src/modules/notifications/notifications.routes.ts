import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  listNotificationsQuerySchema,
  notificationPageSchema,
  notificationParamsSchema,
  preferencesResponseSchema,
  unreadCountSchema,
  updatePreferencesBodySchema,
} from './notifications.schema.js';
import { createNotificationsService } from './notifications.service.js';
import { handleNotificationStream } from './notification-stream.js';

export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createNotificationsService(app.prisma);
  const security = [{ bearerAuth: [] }];
  const tags = ['notifications'];

  app.get(
    '/',
    {
      schema: {
        tags,
        security,
        querystring: listNotificationsQuerySchema,
        response: { 200: notificationPageSchema },
      },
    },
    async (request) => service.list(request.user.sub, request.query),
  );

  app.get(
    '/unread-count',
    { schema: { tags, security, response: { 200: unreadCountSchema } } },
    async (request) => service.unreadCount(request.user.sub),
  );

  app.post('/read-all', { schema: { tags, security } }, async (request, reply) => {
    await service.markAllRead(request.user.sub);
    return reply.status(204).send();
  });

  app.post(
    '/:notificationId/read',
    { schema: { tags, security, params: notificationParamsSchema } },
    async (request, reply) => {
      await service.markRead(request.user.sub, request.params.notificationId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/preferences',
    { schema: { tags, security, response: { 200: preferencesResponseSchema } } },
    async (request) => service.getPreferences(request.user.sub),
  );

  app.patch(
    '/preferences',
    {
      schema: {
        tags,
        security,
        body: updatePreferencesBodySchema,
        response: { 200: preferencesResponseSchema },
      },
    },
    async (request) => service.updatePreferences(request.user.sub, request.body.preferences),
  );

  app.get(
    '/stream',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      schema: { tags, security },
    },
    async (request, reply) => {
      await handleNotificationStream({
        userId: request.user.sub,
        request,
        reply,
        realtime: app.realtime,
        listSince: service.listSince.bind(service),
      });
    },
  );
};
