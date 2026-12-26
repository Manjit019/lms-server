import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import {
  announcementPageSchema,
  announcementParamsSchema,
  announcementSchema,
  courseParamsSchema,
  createAnnouncementBodySchema,
  feedSchema,
  listQuerySchema,
  orgIdParamsSchema,
  unreadSchema,
  updateAnnouncementBodySchema,
} from './announcements.schema.js';
import { createAnnouncementsService } from './announcements.service.js';

export const announcementRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createAnnouncementsService(app.prisma);
  const security = [{ bearerAuth: [] }];
  const tags = ['announcements'];
  const canRead = app.requirePermission('org:read');
  const canWrite = app.requirePermission('announcements:write');
  const canReadCourses = app.requirePermission('courses:read');
  const org = { tags, security, params: orgIdParamsSchema };
  const one = { tags, security, params: announcementParamsSchema };

  // Reading

  app.get(
    '/announcements',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: listQuerySchema, response: { 200: feedSchema } },
    },
    async (request) => service.feed(getTenant(request), request.query),
  );

  app.get(
    '/announcements/unread-count',
    { preHandler: [canRead], schema: { ...org, response: { 200: unreadSchema } } },
    async (request) => service.unreadCount(getTenant(request)),
  );

  app.get(
    '/announcements/manage',
    {
      preHandler: [canWrite],
      schema: { ...org, querystring: listQuerySchema, response: { 200: announcementPageSchema } },
    },
    async (request) => service.manage(getTenant(request), request.query),
  );

  app.get(
    '/announcements/:announcementId',
    { preHandler: [canRead], schema: { ...one, response: { 200: announcementSchema } } },
    async (request) => service.get(getTenant(request), request.params.announcementId),
  );

  app.post(
    '/announcements/:announcementId/read',
    { preHandler: [canRead], schema: one },
    async (request, reply) => {
      await service.markRead(getTenant(request), request.params.announcementId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/courses/:courseId/announcements',
    {
      preHandler: [canReadCourses],
      schema: {
        tags,
        security,
        params: courseParamsSchema,
        querystring: listQuerySchema,
        response: { 200: announcementPageSchema },
      },
    },
    async (request) =>
      service.forCourse(getTenant(request), request.params.courseId, request.query),
  );

  // Writing

  app.post(
    '/announcements',
    {
      preHandler: [canWrite],
      schema: { ...org, body: createAnnouncementBodySchema, response: { 201: announcementSchema } },
    },
    async (request, reply) => {
      const created = await service.create(getTenant(request), request.body);
      return reply.status(201).send(created);
    },
  );

  app.patch(
    '/announcements/:announcementId',
    {
      preHandler: [canWrite],
      schema: { ...one, body: updateAnnouncementBodySchema, response: { 200: announcementSchema } },
    },
    async (request) =>
      service.update(getTenant(request), request.params.announcementId, request.body),
  );

  app.post(
    '/announcements/:announcementId/publish',
    { preHandler: [canWrite], schema: { ...one, response: { 200: announcementSchema } } },
    async (request) => service.publish(getTenant(request), request.params.announcementId),
  );

  app.delete(
    '/announcements/:announcementId',
    { preHandler: [canWrite], schema: one },
    async (request, reply) => {
      await service.remove(getTenant(request), request.params.announcementId);
      return reply.status(204).send();
    },
  );
};
