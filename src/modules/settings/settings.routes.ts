import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { BadRequestError } from '../../shared/errors/app-error.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import {
  LOGO_MAX_BYTES,
  orgSettingsViewSchema,
  updateSettingsBodySchema,
} from './settings.schema.js';
import { createSettingsService } from './settings.service.js';

export const settingsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createSettingsService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const security = [{ bearerAuth: [] }];
  const tags = ['organization settings'];
  const canRead = app.requirePermission('org:read');
  const canUpdate = app.requirePermission('org:update');

  app.get(
    '/',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        response: { 200: orgSettingsViewSchema },
      },
    },
    async (request) => service.get(request.params.orgId),
  );

  app.patch(
    '/',
    {
      preHandler: [canUpdate],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        body: updateSettingsBodySchema,
        response: { 200: orgSettingsViewSchema },
      },
    },
    async (request) => service.update(request.params.orgId, request.body),
  );

  app.put(
    '/logo',
    {
      preHandler: [canUpdate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        consumes: ['multipart/form-data'],
        response: { 200: orgSettingsViewSchema },
      },
    },
    async (request) => {
      const file = await request.file({ limits: { fileSize: LOGO_MAX_BYTES } });
      if (!file) throw new BadRequestError('Attach an image in the "file" form field');
      return service.setLogo(request.params.orgId, await file.toBuffer());
    },
  );

  app.delete(
    '/logo',
    {
      preHandler: [canUpdate],
      schema: { tags, security, params: orgIdParamsSchema },
    },
    async (request, reply) => {
      await service.removeLogo(request.params.orgId);
      return reply.status(204).send();
    },
  );
};
