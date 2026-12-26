import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { createMetadataService } from '../catalog/metadata.service.js';
import { createDiscoveryService } from '../discovery/discovery.service.js';
import { createNotificationsService } from '../notifications/notifications.service.js';
import { createActivityService } from './activity.service.js';
import { createDashboardService } from './dashboard.service.js';
import {
  courseGoalBodySchema,
  dashboardSchema,
  goalsSchema,
  weeklyGoalBodySchema,
} from './goals.schema.js';
import { createGoalsService } from './goals.service.js';
import { courseParamsSchema, orgIdParamsSchema } from './learning.schema.js';
import { createLibraryService } from './library.service.js';

export const goalRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const activity = createActivityService(app.prisma);
  const library = createLibraryService({ prisma: app.prisma, storage: app.storage });
  const goals = createGoalsService(app.prisma);
  const metadata = createMetadataService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const discovery = createDiscoveryService({ prisma: app.prisma, storage: app.storage, metadata });
  const notifications = createNotificationsService(app.prisma);
  const dashboard = createDashboardService({ activity, goals, library, discovery, notifications });

  const security = [{ bearerAuth: [] }];
  const tags = ['goals and dashboard'];
  const canRead = app.requirePermission('courses:read');

  app.get(
    '/me/goals',
    {
      preHandler: [canRead],
      schema: { tags, security, params: orgIdParamsSchema, response: { 200: goalsSchema } },
    },
    async (request) => goals.getGoals(getTenant(request)),
  );

  app.put(
    '/me/goals/weekly',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        body: weeklyGoalBodySchema,
        response: { 200: goalsSchema },
      },
    },
    async (request) => goals.setWeekly(getTenant(request), request.body),
  );

  app.put(
    '/courses/:courseId/goal',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: courseParamsSchema,
        body: courseGoalBodySchema,
        response: { 200: goalsSchema },
      },
    },
    async (request) =>
      goals.setCourseGoal(getTenant(request), request.params.courseId, request.body.dueDate),
  );

  app.delete(
    '/courses/:courseId/goal',
    { preHandler: [canRead], schema: { tags, security, params: courseParamsSchema } },
    async (request, reply) => {
      await goals.removeCourseGoal(getTenant(request), request.params.courseId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/dashboard',
    {
      preHandler: [canRead],
      schema: { tags, security, params: orgIdParamsSchema, response: { 200: dashboardSchema } },
    },
    async (request) => dashboard.get(getTenant(request)),
  );
};
