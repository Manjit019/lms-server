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
import { auditMeta, recordAudit } from '../audit/audit.js';
import { createTwoFactorService } from '../auth/two-factor.service.js';
import type { FastifyRequest } from 'fastify';
import {
  recoveryCodesResponseSchema,
  twoFactorEnableBodySchema,
  twoFactorManageBodySchema,
  twoFactorSetupBodySchema,
  twoFactorSetupResponseSchema,
  twoFactorStatusSchema,
} from '../auth/auth.schema.js';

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

  const twoFactor = createTwoFactorService({ prisma: app.prisma, redis: app.redis });

  const meta = (request: FastifyRequest) => ({
    ip: request.ip,
    userAgent: request.headers['user-agent'],
  });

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
      await recordAudit(
        app.prisma,
        { ...auditMeta(request), action: 'auth.password_changed' },
        app.log,
      );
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

  // 2fa

  app.get(
    '/2fa',
    { schema: { tags, security, response: { 200: twoFactorStatusSchema } } },
    async (request) => twoFactor.status(request.user.sub),
  );

  app.post(
    '/2fa/setup',
    {
      config: limit(5),
      schema: {
        tags,
        security,
        body: twoFactorSetupBodySchema,
        response: { 200: twoFactorSetupResponseSchema },
      },
    },
    async (request) => twoFactor.begin(request.user.sub, request.body.password),
  );

  app.post(
    '/2fa/enable',
    {
      config: limit(10),
      schema: {
        tags,
        security,
        body: twoFactorEnableBodySchema,
        response: { 200: recoveryCodesResponseSchema },
      },
    },
    async (request) => twoFactor.enable(request.user.sub, request.body.code, meta(request)),
  );

  app.post(
    '/2fa/disable',
    { config: limit(5), schema: { tags, security, body: twoFactorManageBodySchema } },
    async (request, reply) => {
      const { password, ...factor } = request.body;
      await twoFactor.disable(request.user.sub, password, factor, meta(request));
      return reply.status(204).send();
    },
  );

  app.post(
    '/2fa/recovery-codes',
    {
      config: limit(5),
      schema: {
        tags,
        security,
        body: twoFactorManageBodySchema,
        response: { 200: recoveryCodesResponseSchema },
      },
    },
    async (request) => {
      const { password, ...factor } = request.body;
      return twoFactor.regenerateRecoveryCodes(request.user.sub, password, factor, meta(request));
    },
  );
};
