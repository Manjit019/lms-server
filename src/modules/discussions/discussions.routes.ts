import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import {
  commentsSchema,
  courseParamsSchema,
  createPostBodySchema,
  createThreadBodySchema,
  editPostBodySchema,
  lessonParamsSchema,
  listQuerySchema,
  moderateThreadBodySchema,
  participantsQuerySchema,
  participantsSchema,
  postPageSchema,
  postParamsSchema,
  postSchema,
  reactionParamsSchema,
  renameThreadBodySchema,
  reportBodySchema,
  reportPageSchema,
  reportParamsSchema,
  reportsQuerySchema,
  resolveBodySchema,
  threadDetailSchema,
  threadListSchema,
  threadParamsSchema,
  threadSchema,
} from './discussions.schema.js';
import { createViews } from './discussions.views.js';
import { createModerationService } from './moderation.service.js';
import { createPostsService } from './posts.service.js';
import { createThreadsService } from './threads.service.js';

export const discussionRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const views = createViews(app.storage);
  const threads = createThreadsService({ prisma: app.prisma, views });
  const posts = createPostsService({ prisma: app.prisma, views });
  const moderation = createModerationService(app.prisma);

  const security = [{ bearerAuth: [] }];
  const tags = ['discussions'];
  const canReadCourse = app.requirePermission('courses:read');
  const canRead = app.requirePermission('org:read');
  const canModerate = app.requirePermission('discussions:moderate');
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

  const course = { tags, security, params: courseParamsSchema };
  const thread = { tags, security, params: threadParamsSchema };
  const post = { tags, security, params: postParamsSchema };
  const lesson = { tags, security, params: lessonParamsSchema };

  // Threads

  app.get(
    '/courses/:courseId/threads',
    {
      preHandler: [canReadCourse],
      schema: { ...course, querystring: listQuerySchema, response: { 200: threadListSchema } },
    },
    async (request) => threads.list(getTenant(request), request.params.courseId, request.query),
  );

  app.post(
    '/courses/:courseId/threads',
    {
      preHandler: [canReadCourse],
      config: limit(10),
      schema: { ...course, body: createThreadBodySchema, response: { 201: threadDetailSchema } },
    },
    async (request, reply) => {
      const created = await threads.create(
        getTenant(request),
        request.params.courseId,
        request.body,
      );
      return reply.status(201).send(created);
    },
  );

  app.get(
    '/threads/:threadId',
    { preHandler: [canRead], schema: { ...thread, response: { 200: threadDetailSchema } } },
    async (request) => threads.get(getTenant(request), request.params.threadId),
  );

  app.patch(
    '/threads/:threadId',
    {
      preHandler: [canRead],
      schema: { ...thread, body: renameThreadBodySchema, response: { 200: threadSchema } },
    },
    async (request) =>
      threads.rename(getTenant(request), request.params.threadId, request.body.title),
  );

  app.delete(
    '/threads/:threadId',
    { preHandler: [canRead], schema: thread },
    async (request, reply) => {
      await threads.remove(getTenant(request), request.params.threadId);
      return reply.status(204).send();
    },
  );

  app.put(
    '/threads/:threadId/moderation',
    {
      preHandler: [canModerate],
      schema: { ...thread, body: moderateThreadBodySchema },
    },
    async (request, reply) => {
      await threads.moderate(getTenant(request), request.params.threadId, request.body);
      return reply.status(204).send();
    },
  );

  // Posts

  app.get(
    '/threads/:threadId/posts',
    {
      preHandler: [canRead],
      schema: { ...thread, querystring: listQuerySchema, response: { 200: postPageSchema } },
    },
    async (request) => posts.listRoots(getTenant(request), request.params.threadId, request.query),
  );

  app.post(
    '/threads/:threadId/posts',
    {
      preHandler: [canRead],
      config: limit(20),
      schema: { ...thread, body: createPostBodySchema, response: { 201: postSchema } },
    },
    async (request, reply) => {
      const created = await posts.reply(getTenant(request), request.params.threadId, request.body);
      return reply.status(201).send(created);
    },
  );

  app.get(
    '/posts/:postId/replies',
    {
      preHandler: [canRead],
      schema: { ...post, querystring: listQuerySchema, response: { 200: postPageSchema } },
    },
    async (request) => posts.listReplies(getTenant(request), request.params.postId, request.query),
  );

  app.patch(
    '/posts/:postId',
    {
      preHandler: [canRead],
      schema: { ...post, body: editPostBodySchema, response: { 200: postSchema } },
    },
    async (request) => posts.edit(getTenant(request), request.params.postId, request.body),
  );

  app.delete('/posts/:postId', { preHandler: [canRead], schema: post }, async (request, reply) => {
    await posts.remove(getTenant(request), request.params.postId);
    return reply.status(204).send();
  });

  // Reactions

  app.put(
    '/posts/:postId/reactions/:reaction',
    {
      preHandler: [canRead],
      config: limit(60),
      schema: { tags, security, params: reactionParamsSchema },
    },
    async (request, reply) => {
      await posts.react(getTenant(request), request.params.postId, request.params.reaction);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/posts/:postId/reactions/:reaction',
    { preHandler: [canRead], schema: { tags, security, params: reactionParamsSchema } },
    async (request, reply) => {
      await posts.unreact(getTenant(request), request.params.postId, request.params.reaction);
      return reply.status(204).send();
    },
  );

  // Lesson comments

  app.get(
    '/courses/:courseId/lessons/:lessonId/comments',
    {
      preHandler: [canReadCourse],
      schema: { ...lesson, querystring: listQuerySchema, response: { 200: commentsSchema } },
    },
    async (request) =>
      posts.comments(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.query,
      ),
  );

  app.post(
    '/courses/:courseId/lessons/:lessonId/comments',
    {
      preHandler: [canReadCourse],
      config: limit(20),
      schema: {
        ...lesson,
        body: editPostBodySchema,
        response: { 201: postSchema },
      },
    },
    async (request, reply) => {
      const created = await posts.addComment(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.body,
      );
      return reply.status(201).send(created);
    },
  );

  app.get(
    '/courses/:courseId/participants',
    {
      preHandler: [canReadCourse],
      schema: {
        ...course,
        querystring: participantsQuerySchema,
        response: { 200: participantsSchema },
      },
    },
    async (request) =>
      posts.participants(getTenant(request), request.params.courseId, request.query.q),
  );

  // Reporting and moderation

  app.post(
    '/posts/:postId/report',
    {
      preHandler: [canRead],
      config: limit(10),
      schema: { ...post, body: reportBodySchema },
    },
    async (request, reply) => {
      await moderation.report(getTenant(request), request.params.postId, request.body);
      return reply.status(204).send();
    },
  );

  app.post(
    '/posts/:postId/hide',
    { preHandler: [canModerate], schema: post },
    async (request, reply) => {
      await moderation.hide(getTenant(request), request.params.postId);
      return reply.status(204).send();
    },
  );

  app.post(
    '/posts/:postId/unhide',
    { preHandler: [canModerate], schema: post },
    async (request, reply) => {
      await moderation.unhide(getTenant(request), request.params.postId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/courses/:courseId/moderation/reports',
    {
      preHandler: [canModerate],
      schema: { ...course, querystring: reportsQuerySchema, response: { 200: reportPageSchema } },
    },
    async (request) =>
      moderation.listReports(getTenant(request), request.params.courseId, request.query),
  );

  app.post(
    '/courses/:courseId/moderation/reports/:reportId/resolve',
    {
      preHandler: [canModerate],
      schema: { tags, security, params: reportParamsSchema, body: resolveBodySchema },
    },
    async (request, reply) => {
      await moderation.resolve(
        getTenant(request),
        request.params.courseId,
        request.params.reportId,
        request.body,
      );
      return reply.status(204).send();
    },
  );
};
