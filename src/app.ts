import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { env } from './config/env.js';
import { healthRoutes } from './modules/health/health.routes.js';
import errorHandler from './plugins/error-handler.js';
import security from './plugins/security.js';
import swagger from './plugins/swagger.js';
import db from './plugins/db.js';
import redis from './plugins/redis.js';
import rateLimit from './plugins/rate-limit.js';
import auth from './plugins/auth.js';
import livekitPlugin from './plugins/livekit.js';
import metricsPlugin from './plugins/metrics.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import tenant from './plugins/tenant.js';
import { organizationRoutes } from './modules/organizations/organizations.routes.js';
import { courseRoutes } from './modules/courses/courses.routes.js';
import { curriculumRoutes } from './modules/curriculum/curriculum.routes.js';
import storage from './plugins/storage.js';
import multipart from './plugins/multipart.js';
import { attachmentRoutes } from './modules/attachments/attachments.routes.js';
import { enrollmentRoutes } from './modules/enrollments/enrollments.routes.js';
import { quizRoutes } from './modules/quizzes/quizzes.routes.js';
import jobs from './plugins/jobs.js';
import { accountRoutes } from './modules/account/account.routes.js';
import { settingsRoutes } from './modules/settings/settings.routes.js';
import realtime from './plugins/realtime.js';
import { notificationRoutes } from './modules/notifications/notifications.routes.js';
import { categoryRoutes } from './modules/catalog/categories.routes.js';
import { courseCatalogRoutes } from './modules/catalog/course-catalog.routes.js';
import { memberDiscoveryRoutes } from './modules/discovery/discovery.member.routes.js';
import { publicDiscoveryRoutes } from './modules/discovery/discovery.public.routes.js';
import { learningRoutes } from './modules/learning/learning.routes.js';
import { goalRoutes } from './modules/learning/goals.routes.js';
import { groupRoutes } from './modules/groups/groups.routes.js';
import { announcementRoutes } from './modules/announcements/announcements.routes.js';
import { discussionRoutes } from './modules/discussions/discussions.routes.js';
import { messageRoutes } from './modules/messages/messages.routes.js';
import { certificateRoutes } from './modules/certificates/certificates.routes.js';
import { publicCertificateRoutes } from './modules/certificates/certificates.public.routes.js';
import { analyticsRoutes } from './modules/analytics/analytics.routes.js';
import { gamificationRoutes } from './modules/gamification/gamification.routes.js';
import { liveRoutes } from './modules/live/live.routes.js';
import { liveWebhookRoutes } from './modules/live/live.webhook.js';
import { liveRoomRoutes } from './modules/live/live.room.routes.js';
import { liveRecordingRoutes } from './modules/live/live.recording.routes.js';
import { liveStreamPublicRoutes, liveStreamRoutes } from './modules/live/live.stream.routes.js';
import { auditRoutes } from './modules/audit/audit.routes.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      ...(env.NODE_ENV === 'development' && {
        transport: { target: 'pino-pretty' },
      }),
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: request.url.replace(/\/live-stream\/[^/]+\//, '/live-stream/[token]/'),
            host: request.host,
            remoteAddress: request.ip,
          };
        },
      },
    },
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
    trustProxy: env.TRUST_PROXY > 0 ? (address, hop) => hop < env.TRUST_PROXY : false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  await app.register(errorHandler);
  await app.register(security);
  await app.register(swagger);
  await app.register(db);
  await app.register(redis);
  await app.register(rateLimit);
  await app.register(auth);
  await app.register(tenant);
  await app.register(storage);
  await app.register(multipart);
  await app.register(jobs);
  await app.register(realtime);
  await app.register(livekitPlugin);
  await app.register(metricsPlugin);

  await app.register(healthRoutes, { prefix: '/health' });
  await app.register(authRoutes, { prefix: '/api/v1/auth' });
  await app.register(accountRoutes, { prefix: '/api/v1/users/me' });
  await app.register(organizationRoutes, { prefix: '/api/v1/orgs' });
  await app.register(settingsRoutes, { prefix: '/api/v1/orgs/:orgId/settings' });
  await app.register(courseRoutes, { prefix: '/api/v1/orgs/:orgId/courses' });
  await app.register(categoryRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(courseCatalogRoutes, {
    prefix: '/api/v1/orgs/:orgId/courses/:courseId',
  });
  await app.register(curriculumRoutes, {
    prefix: '/api/v1/orgs/:orgId/courses/:courseId',
  });
  await app.register(attachmentRoutes, {
    prefix: '/api/v1/orgs/:orgId/courses/:courseId',
  });
  await app.register(enrollmentRoutes, {
    prefix: '/api/v1/orgs/:orgId/courses/:courseId',
  });

  await app.register(quizRoutes, {
    prefix: '/api/v1/orgs/:orgId/courses/:courseId',
  });

  await app.register(notificationRoutes, { prefix: '/api/v1/notifications' });

  await app.register(memberDiscoveryRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(publicDiscoveryRoutes, { prefix: '/api/v1/public/orgs/:orgSlug' });
  await app.register(learningRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(goalRoutes, { prefix: '/api/v1/orgs/:orgId' });

  await app.register(groupRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(announcementRoutes, { prefix: '/api/v1/orgs/:orgId' });

  await app.register(discussionRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(messageRoutes, { prefix: '/api/v1/orgs/:orgId' });

  await app.register(certificateRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(publicCertificateRoutes, { prefix: '/api/v1/public/certificates' });

  await app.register(analyticsRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(gamificationRoutes, { prefix: '/api/v1/orgs/:orgId' });

  await app.register(liveRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(liveWebhookRoutes, { prefix: '/api/v1' });
  await app.register(liveRoomRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(liveRecordingRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(liveStreamRoutes, { prefix: '/api/v1/orgs/:orgId' });
  await app.register(liveStreamPublicRoutes, { prefix: '/api/v1' });

  await app.register(auditRoutes, { prefix: '/api/v1/orgs/:orgId' });

  return app;
}
