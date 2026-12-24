import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { BadRequestError } from '../../shared/errors/app-error.js';
import {
  courseDetailSchema,
  courseParamsSchema,
  setCategoriesBodySchema,
  setInstructorsBodySchema,
  setPrerequisitesBodySchema,
  THUMBNAIL_MAX_BYTES,
  updateMetadataBodySchema,
} from './catalog.schema.js';
import { createMetadataService } from './metadata.service.js';

export const courseCatalogRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createMetadataService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const security = [{ bearerAuth: [] }];
  const tags = ['catalog'];
  const canRead = app.requirePermission('courses:read');
  const canWrite = app.requirePermission('courses:write');
  const base = { tags, security, params: courseParamsSchema };
  const detailed = { 200: courseDetailSchema };

  // Everything a course page needs. Drafts are visible to staff only.
  app.get(
    '/details',
    { preHandler: [canRead], schema: { ...base, response: detailed } },
    async (request) => service.getDetails(getTenant(request), request.params.courseId),
  );

  app.patch(
    '/metadata',
    {
      preHandler: [canWrite],
      schema: { ...base, body: updateMetadataBodySchema, response: detailed },
    },
    async (request) =>
      service.updateMetadata(getTenant(request), request.params.courseId, request.body),
  );

  app.put(
    '/thumbnail',
    {
      preHandler: [canWrite],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { ...base, consumes: ['multipart/form-data'], response: detailed },
    },
    async (request) => {
      const file = await request.file({ limits: { fileSize: THUMBNAIL_MAX_BYTES } });
      if (!file) throw new BadRequestError('Attach an image in the "file" form field');
      return service.setThumbnail(
        getTenant(request),
        request.params.courseId,
        await file.toBuffer(),
      );
    },
  );

  app.delete('/thumbnail', { preHandler: [canWrite], schema: base }, async (request, reply) => {
    await service.removeThumbnail(getTenant(request), request.params.courseId);
    return reply.status(204).send();
  });

  app.put(
    '/categories',
    {
      preHandler: [canWrite],
      schema: { ...base, body: setCategoriesBodySchema, response: detailed },
    },
    async (request) =>
      service.setCategories(getTenant(request), request.params.courseId, request.body.categoryIds),
  );

  app.put(
    '/prerequisites',
    {
      preHandler: [canWrite],
      schema: { ...base, body: setPrerequisitesBodySchema, response: detailed },
    },
    async (request) =>
      service.setPrerequisites(getTenant(request), request.params.courseId, request.body.courseIds),
  );

  app.put(
    '/instructors',
    {
      preHandler: [canWrite],
      schema: { ...base, body: setInstructorsBodySchema, response: detailed },
    },
    async (request) =>
      service.setInstructors(getTenant(request), request.params.courseId, request.body.userIds),
  );
};
