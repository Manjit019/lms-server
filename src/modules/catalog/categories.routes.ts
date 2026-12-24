import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import {
  categoryParamsSchema,
  categoryResponseSchema,
  categoryTreeSchema,
  createCategoryBodySchema,
  instructorDetailSchema,
  instructorListSchema,
  instructorParamsSchema,
  tagSuggestionsSchema,
  updateCategoryBodySchema,
} from './catalog.schema.js';
import { createCategoriesService } from './categories.service.js';
import { createInstructorsService } from './instructors.service.js';

const toCategoryResponse = (c: {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  position: number;
}) => ({
  id: c.id,
  parentId: c.parentId,
  name: c.name,
  slug: c.slug,
  description: c.description,
  position: c.position,
});

export const categoryRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const categories = createCategoriesService(app.prisma);
  const instructors = createInstructorsService({ prisma: app.prisma, storage: app.storage });
  const security = [{ bearerAuth: [] }];
  const canRead = app.requirePermission('org:read');
  const canManage = app.requirePermission('org:update');

  app.get(
    '/categories',
    {
      preHandler: [canRead],
      schema: {
        tags: ['catalog'],
        security,
        params: orgIdParamsSchema,
        response: { 200: categoryTreeSchema },
      },
    },
    async (request) => categories.list(getTenant(request)),
  );

  app.post(
    '/categories',
    {
      preHandler: [canManage],
      schema: {
        tags: ['catalog'],
        security,
        params: orgIdParamsSchema,
        body: createCategoryBodySchema,
        response: { 201: categoryResponseSchema },
      },
    },
    async (request, reply) => {
      const created = await categories.create(getTenant(request), request.body);
      return reply.status(201).send(toCategoryResponse(created));
    },
  );

  app.patch(
    '/categories/:categoryId',
    {
      preHandler: [canManage],
      schema: {
        tags: ['catalog'],
        security,
        params: categoryParamsSchema,
        body: updateCategoryBodySchema,
        response: { 200: categoryResponseSchema },
      },
    },
    async (request) =>
      toCategoryResponse(
        await categories.update(getTenant(request), request.params.categoryId, request.body),
      ),
  );

  app.delete(
    '/categories/:categoryId',
    {
      preHandler: [canManage],
      schema: { tags: ['catalog'], security, params: categoryParamsSchema },
    },
    async (request, reply) => {
      await categories.remove(getTenant(request), request.params.categoryId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/tags',
    {
      preHandler: [canRead],
      schema: {
        tags: ['catalog'],
        security,
        params: orgIdParamsSchema,
        response: { 200: tagSuggestionsSchema },
      },
    },
    async (request) => categories.tagSuggestions(getTenant(request)),
  );

  app.get(
    '/instructors',
    {
      preHandler: [canRead],
      schema: {
        tags: ['catalog'],
        security,
        params: orgIdParamsSchema,
        response: { 200: instructorListSchema },
      },
    },
    async (request) => instructors.list(getTenant(request)),
  );

  app.get(
    '/instructors/:userId',
    {
      preHandler: [canRead],
      schema: {
        tags: ['catalog'],
        security,
        params: instructorParamsSchema,
        response: { 200: instructorDetailSchema },
      },
    },
    async (request) => instructors.profile(getTenant(request), request.params.userId),
  );
};
