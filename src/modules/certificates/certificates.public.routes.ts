import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createCertificatesService } from './certificates.service.js';
import { verificationParamsSchema, verificationSchema } from './certificates.schema.js';

export const publicCertificateRoutes: FastifyPluginAsyncZod = async (app) => {
  const certificates = createCertificatesService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });

  // Anyone holding an ID can check it
  app.addHook('onSend', async (_request, reply) => {
    if (reply.statusCode === 200) reply.header('cache-control', 'public, max-age=15');
  });

  app.get(
    '/:verificationId',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['public certificates'],
        params: verificationParamsSchema,
        response: { 200: verificationSchema },
      },
    },
    async (request) => certificates.verify(request.params.verificationId),
  );
};
