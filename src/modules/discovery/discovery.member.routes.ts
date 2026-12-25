import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { createMetadataService } from '../catalog/metadata.service.js';
import {
  cardListSchema,
  catalogPageSchema,
  catalogQuerySchema,
  courseParamsSchema,
  featuredBodySchema,
  listReviewsQuerySchema,
  orgIdParamsSchema,
  reviewBodySchema,
  reviewListSchema,
  reviewParamsSchema,
  reviewSchema,
} from './discovery.schema.js';
import { createDiscoveryService } from './discovery.service.js';
import { createReviewsService } from './reviews.service.js';

export const memberDiscoveryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const metadata = createMetadataService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const discovery = createDiscoveryService({ prisma: app.prisma, storage: app.storage, metadata });
  const reviews = createReviewsService({ prisma: app.prisma, storage: app.storage });
  const security = [{ bearerAuth: [] }];
  const tags = ['discovery'];
  const canRead = app.requirePermission('courses:read');
  const canPublish = app.requirePermission('courses:publish');

  app.get(
    '/catalog/courses',
    {
      preHandler: [canRead],
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        querystring: catalogQuerySchema,
        response: { 200: catalogPageSchema },
      },
    },
    async (request) => {
      const ctx = getTenant(request);
      return discovery.search(ctx.orgId, request.query, ctx.userId);
    },
  );

  app.get(
    '/catalog/featured',
    {
      preHandler: [canRead],
      schema: { tags, security, params: orgIdParamsSchema, response: { 200: cardListSchema } },
    },
    async (request) => {
      const ctx = getTenant(request);
      return discovery.featured(ctx.orgId, ctx.userId);
    },
  );

  app.get(
    '/catalog/recommended',
    {
      preHandler: [canRead],
      schema: { tags, security, params: orgIdParamsSchema, response: { 200: cardListSchema } },
    },
    async (request) => discovery.recommended(getTenant(request)),
  );

  app.put(
    '/courses/:courseId/featured',
    {
      preHandler: [canPublish],
      schema: { tags, security, params: courseParamsSchema, body: featuredBodySchema },
    },
    async (request, reply) => {
      await discovery.setFeatured(
        getTenant(request),
        request.params.courseId,
        request.body.featured,
      );
      return reply.status(204).send();
    },
  );

  // Reviews

  app.get(
    '/courses/:courseId/reviews',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: courseParamsSchema,
        querystring: listReviewsQuerySchema,
        response: { 200: reviewListSchema },
      },
    },
    async (request) => reviews.list(getTenant(request), request.params.courseId, request.query),
  );

  app.put(
    '/courses/:courseId/reviews/me',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: courseParamsSchema,
        body: reviewBodySchema,
        response: { 200: reviewSchema },
      },
    },
    async (request) => reviews.put(getTenant(request), request.params.courseId, request.body),
  );

  app.delete(
    '/courses/:courseId/reviews/me',
    { preHandler: [canRead], schema: { tags, security, params: courseParamsSchema } },
    async (request, reply) => {
      await reviews.removeMine(getTenant(request), request.params.courseId);
      return reply.status(204).send();
    },
  );

  // Moderation: staff can remove any review
  app.delete(
    '/courses/:courseId/reviews/:reviewId',
    { preHandler: [canPublish], schema: { tags, security, params: reviewParamsSchema } },
    async (request, reply) => {
      await reviews.removeById(
        getTenant(request),
        request.params.courseId,
        request.params.reviewId,
      );
      return reply.status(204).send();
    },
  );
};
