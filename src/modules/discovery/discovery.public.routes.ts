import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createMetadataService } from '../catalog/metadata.service.js';
import { categoryTreeSchema } from '../catalog/catalog.schema.js';
import {
  cardListSchema,
  catalogPageSchema,
  catalogQuerySchema,
  listReviewsQuerySchema,
  orgSlugParamsSchema,
  previewLessonSchema,
  publicCourseParamsSchema,
  publicCourseSchema,
  publicLessonParamsSchema,
  publicOrgSchema,
  reviewListSchema,
} from './discovery.schema.js';
import { createDiscoveryService } from './discovery.service.js';
import { createPublicCache } from './public-cache.js';
import { createReviewsService } from './reviews.service.js';

const CACHE_SECONDS = 60;

export const publicDiscoveryRoutes: FastifyPluginAsyncZod = async (app) => {
  const metadata = createMetadataService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const discovery = createDiscoveryService({ prisma: app.prisma, storage: app.storage, metadata });
  const reviews = createReviewsService({ prisma: app.prisma, storage: app.storage });
  const cached = createPublicCache(app.redis);
  const tags = ['public catalog'];
  const searchLimit = { rateLimit: { max: 60, timeWindow: '1 minute' } };

  app.addHook('onSend', async (_request, reply) => {
    if (reply.statusCode === 200) {
      reply.header('cache-control', 'public, max-age=30, stale-while-revalidate=120');
    }
  });

  app.get(
    '/',
    { schema: { tags, params: orgSlugParamsSchema, response: { 200: publicOrgSchema } } },
    async (request) => {
      const { org, settings } = await discovery.resolvePublicOrg(request.params.orgSlug);
      return cached(`${org.id}:info`, CACHE_SECONDS, () => discovery.publicOrgInfo(org, settings));
    },
  );

  app.get(
    '/categories',
    {
      schema: { tags, params: orgSlugParamsSchema, response: { 200: categoryTreeSchema } },
    },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      return cached(`${org.id}:categories`, CACHE_SECONDS, () =>
        discovery.publicCategories(org.id),
      );
    },
  );

  app.get(
    '/featured',
    { schema: { tags, params: orgSlugParamsSchema, response: { 200: cardListSchema } } },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      return cached(`${org.id}:featured`, CACHE_SECONDS, () => discovery.featured(org.id));
    },
  );

  app.get(
    '/courses',
    {
      config: searchLimit,
      schema: {
        tags,
        params: orgSlugParamsSchema,
        querystring: catalogQuerySchema,
        response: { 200: catalogPageSchema },
      },
    },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      const load = () => discovery.search(org.id, request.query);

      // Free-text searches are not cached
      if (request.query.q) return load();
      const key = JSON.stringify(
        Object.entries(request.query).sort(([a], [b]) => a.localeCompare(b)),
      );
      return cached(`${org.id}:courses:${key}`, CACHE_SECONDS, load);
    },
  );

  app.get(
    '/courses/:courseSlug',
    { schema: { tags, params: publicCourseParamsSchema, response: { 200: publicCourseSchema } } },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      return cached(`${org.id}:course:${request.params.courseSlug}`, CACHE_SECONDS, () =>
        discovery.publicCourse(org.id, request.params.courseSlug),
      );
    },
  );

  // Only lessons marked as previews
  app.get(
    '/courses/:courseSlug/lessons/:lessonId',
    {
      schema: { tags, params: publicLessonParamsSchema, response: { 200: previewLessonSchema } },
    },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      return discovery.publicPreviewLesson(
        org.id,
        request.params.courseSlug,
        request.params.lessonId,
      );
    },
  );

  app.get(
    '/courses/:courseSlug/reviews',
    {
      config: searchLimit,
      schema: {
        tags,
        params: publicCourseParamsSchema,
        querystring: listReviewsQuerySchema,
        response: { 200: reviewListSchema },
      },
    },
    async (request) => {
      const { org } = await discovery.resolvePublicOrg(request.params.orgSlug);
      const courseId = await discovery.publicCourseId(org.id, request.params.courseSlug);
      return reviews.listPublic(org.id, courseId, request.query);
    },
  );
};
