import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { BadRequestError } from '../../shared/errors/app-error.js';
import {
  AVATAR_MAX_BYTES,
  changeEmailBodySchema,
  changePasswordBodySchema,
  deleteAccountBodySchema,
  profileSchema,
  sessionParamsSchema,
  sessionSchema,
  updateProfileBodySchema,
} from './account.schema.js';
import { createAccountService } from './account.service.js';

export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createAccountService({
    prisma: app.prisma,
    redis: app.redis,
    storage: app.storage,
    jobs: app.jobs,
    log: app.log,
  });
  const security = [{ bearerAuth: [] }];
  const tags = ['account'];
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

  app.get('/', { schema: { tags, security, response: { 200: profileSchema } } }, async (request) =>
    service.getProfile(request.user.sub),
  );

  app.patch(
    '/',
    {
      schema: {
        tags,
        security,
        body: updateProfileBodySchema,
        response: { 200: profileSchema },
      },
    },
    async (request) => service.updateProfile(request.user.sub, request.body),
  );

  app.put(
    '/avatar',
    {
      config: limit(10),
      schema: {
        tags,
        security,
        consumes: ['multipart/form-data'],
        response: { 200: profileSchema },
      },
    },
    async (request) => {
      const file = await request.file({ limits: { fileSize: AVATAR_MAX_BYTES } });
      if (!file) throw new BadRequestError('Attach an image in the "file" form field');
      return service.setAvatar(request.user.sub, await file.toBuffer());
    },
  );

  app.delete('/avatar', { schema: { tags, security } }, async (request, reply) => {
    await service.removeAvatar(request.user.sub);
    return reply.status(204).send();
  });

  app.post(
    '/password',
    { config: limit(5), schema: { tags, security, body: changePasswordBodySchema } },
    async (request, reply) => {
      await service.changePassword(request.user.sub, request.user.sid, request.body);
      return reply.status(204).send();
    },
  );

  app.post(
    '/email',
    { config: limit(3), schema: { tags, security, body: changeEmailBodySchema } },
    async (request, reply) => {
      await service.requestEmailChange(request.user.sub, request.body);
      return reply.status(202).send();
    },
  );

  app.get(
    '/sessions',
    { schema: { tags, security, response: { 200: z.array(sessionSchema) } } },
    async (request) => service.listSessions(request.user.sub, request.user.sid),
  );

  app.delete('/sessions', { schema: { tags, security } }, async (request, reply) => {
    await service.revokeOtherSessions(request.user.sub, request.user.sid);
    return reply.status(204).send();
  });

  app.delete(
    '/sessions/:sessionId',
    { schema: { tags, security, params: sessionParamsSchema } },
    async (request, reply) => {
      await service.revokeSession(request.user.sub, request.params.sessionId);
      return reply.status(204).send();
    },
  );

  app.post(
    '/delete-account',
    { config: limit(3), schema: { tags, security, body: deleteAccountBodySchema } },
    async (request, reply) => {
      await service.deleteAccount(request.user.sub, request.body.password);
      return reply.status(204).send();
    },
  );
};
