import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { createAnalyticsService } from './analytics.service.js';
import {
  courseParamsSchema,
  coursesQuerySchema,
  downloadSchema,
  exportBodySchema,
  exportListSchema,
  exportParamsSchema,
  exportSchema,
  groupAnalyticsSchema,
  groupParamsSchema,
  instructorSchema,
  learnerDetailSchema,
  learnerParamsSchema,
  learnersQuerySchema,
  learnersSchema,
  membersQuerySchema,
  myQuizPerformanceSchema,
  orgCoursesSchema,
  orgIdParamsSchema,
  overviewSchema,
  quizzesSchema,
  rangeQuerySchema,
  courseSummarySchema,
} from './analytics.schema.js';
import { createExportsService } from './exports.service.js';

export const analyticsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const analytics = createAnalyticsService(app.prisma);
  const exports_ = createExportsService({
    prisma: app.prisma,
    storage: app.storage,
    jobs: app.jobs,
  });

  const security = [{ bearerAuth: [] }];
  const tags = ['analytics'];
  const canRead = app.requirePermission('org:read');
  const canAnalyze = app.requirePermission('analytics:read');
  const canAnalyzeOrg = app.requirePermission('analytics:org');
  const org = { tags, security, params: orgIdParamsSchema };
  const course = { tags, security, params: courseParamsSchema };

  // Organization (administrators)

  app.get(
    '/analytics/overview',
    {
      preHandler: [canAnalyzeOrg],
      schema: { ...org, querystring: rangeQuerySchema, response: { 200: overviewSchema } },
    },
    async (request) => analytics.overview(getTenant(request), request.query.days),
  );

  app.get(
    '/analytics/courses',
    {
      preHandler: [canAnalyzeOrg],
      schema: { ...org, querystring: coursesQuerySchema, response: { 200: orgCoursesSchema } },
    },
    async (request) => analytics.orgCourses(getTenant(request), request.query.sort),
  );

  app.get(
    '/groups/:groupId/analytics',
    {
      preHandler: [canAnalyzeOrg],
      schema: {
        tags,
        security,
        params: groupParamsSchema,
        querystring: membersQuerySchema,
        response: { 200: groupAnalyticsSchema },
      },
    },
    async (request) => analytics.group(getTenant(request), request.params.groupId, request.query),
  );

  // Instructors

  app.get(
    '/analytics/instructor',
    { preHandler: [canAnalyze], schema: { ...org, response: { 200: instructorSchema } } },
    async (request) => analytics.instructorOverview(getTenant(request)),
  );

  app.get(
    '/courses/:courseId/analytics',
    {
      preHandler: [canAnalyze],
      schema: { ...course, querystring: rangeQuerySchema, response: { 200: courseSummarySchema } },
    },
    async (request) =>
      analytics.courseSummary(getTenant(request), request.params.courseId, request.query.days),
  );

  app.get(
    '/courses/:courseId/analytics/quizzes',
    { preHandler: [canAnalyze], schema: { ...course, response: { 200: quizzesSchema } } },
    async (request) => analytics.courseQuizzes(getTenant(request), request.params.courseId),
  );

  app.get(
    '/courses/:courseId/analytics/learners',
    {
      preHandler: [canAnalyze],
      schema: { ...course, querystring: learnersQuerySchema, response: { 200: learnersSchema } },
    },
    async (request) =>
      analytics.courseLearners(getTenant(request), request.params.courseId, request.query),
  );

  app.get(
    '/courses/:courseId/analytics/learners/:userId',
    {
      preHandler: [canAnalyze],
      schema: {
        tags,
        security,
        params: learnerParamsSchema,
        response: { 200: learnerDetailSchema },
      },
    },
    async (request) =>
      analytics.learner(getTenant(request), request.params.courseId, request.params.userId),
  );

  // Learners

  app.get(
    '/me/quiz-performance',
    { preHandler: [canRead], schema: { ...org, response: { 200: myQuizPerformanceSchema } } },
    async (request) => analytics.myQuizPerformance(getTenant(request)),
  );

  //Exports

  app.post(
    '/analytics/exports',
    {
      preHandler: [canAnalyze],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { ...org, body: exportBodySchema, response: { 202: exportSchema } },
    },
    async (request, reply) => {
      const created = await exports_.request(getTenant(request), request.body);
      return reply.status(202).send(created);
    },
  );

  app.get(
    '/analytics/exports',
    { preHandler: [canAnalyze], schema: { ...org, response: { 200: exportListSchema } } },
    async (request) => exports_.list(getTenant(request)),
  );

  app.get(
    '/analytics/exports/:exportId/download',
    {
      preHandler: [canAnalyze],
      schema: { tags, security, params: exportParamsSchema, response: { 200: downloadSchema } },
    },
    async (request) => exports_.downloadUrl(getTenant(request), request.params.exportId),
  );
};
