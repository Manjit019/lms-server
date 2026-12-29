import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createAuthService } from './auth.service.js';
import {
  authResponseSchema,
  forgotPasswordBodySchema,
  loginBodySchema,
  loginResponseSchema,
  refreshBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  tokensResponseSchema,
  twoFactorLoginBodySchema,
  verifyEmailBodySchema,
} from './auth.schema.js';
import { publicUserSchema } from '../users/users.schema.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const clientMeta = (request: FastifyRequest) => ({
  ip: request.ip,
  userAgent: request.headers['user-agent'],
});

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const service = createAuthService(
    app.prisma,
    app.redis,
    (userId, sessionId) => app.jwt.sign({ sub: userId, sid: sessionId }, { jti: randomUUID() }),
    app.jobs,
    app.log,
  );

  app.post(
    '/register',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        body: registerBodySchema,
        response: { 201: authResponseSchema },
      },
    },
    async (request, reply) => {
      const result = await service.register(request.body, clientMeta(request));
      return reply.status(201).send(result);
    },
  );

  app.post(
    '/login',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        body: loginBodySchema,
        response: { 200: loginResponseSchema },
      },
    },
    async (request) => service.login(request.body, clientMeta(request)),
  );

  app.post(
    '/login/2fa',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        body: twoFactorLoginBodySchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request) => service.loginWithTwoFactor(request.body, clientMeta(request)),
  );

  app.post(
    '/refresh',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        body: refreshBodySchema,
        response: { 200: tokensResponseSchema },
      },
    },
    async (request) => service.refresh(request.body.refreshToken, clientMeta(request)),
  );

  app.post(
    '/logout',
    {
      schema: {
        tags: ['auth'],
        body: refreshBodySchema,
      },
    },
    async (request, reply) => {
      await service.logout(request.body.refreshToken);
      return reply.status(204).send();
    },
  );

  app.post(
    '/verify-email',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], body: verifyEmailBodySchema },
    },
    async (request, reply) => {
      await service.verifyEmail(request.body.token);
      return reply.status(204).send();
    },
  );

  app.post(
    '/confirm-email-change',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], body: verifyEmailBodySchema },
    },
    async (request, reply) => {
      await service.confirmEmailChange(request.body.token);
      return reply.status(204).send();
    },
  );

  app.post(
    '/resend-verification',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], security: [{ bearerAuth: [] }] },
    },
    async (request, reply) => {
      await service.resendVerification(request.user.sub);
      return reply.status(202).send();
    },
  );

  app.post(
    '/forgot-password',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        body: forgotPasswordBodySchema,
        response: { 202: z.object({ message: z.string() }) },
      },
    },
    async (request, reply) => {
      await service.forgotPassword(request.body.email);
      return reply.status(202).send({
        message: 'If an account exists for that email, a reset link is on its way.',
      });
    },
  );

  app.post(
    '/reset-password',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], body: resetPasswordBodySchema },
    },
    async (request, reply) => {
      await service.resetPassword(request.body.token, request.body.password);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me',
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ['auth'],
        security: [{ bearerAuth: [] }],
        response: { 200: publicUserSchema },
      },
    },
    async (request) => service.getProfile(request.user.sub),
  );
};
