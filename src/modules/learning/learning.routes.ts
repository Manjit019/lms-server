import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getTenant } from '../../plugins/tenant.js';
import { createActivityService } from './activity.service.js';
import {
  bookmarksSchema,
  continueSchema,
  courseParamsSchema,
  historyQuerySchema,
  historySchema,
  lessonParamsSchema,
  limitQuerySchema,
  myNotesQuerySchema,
  myNotesSchema,
  noteBodySchema,
  noteParamsSchema,
  noteSchema,
  orgIdParamsSchema,
  positionBodySchema,
  recentSchema,
  resourcesSchema,
  statsSchema,
  updateNoteBodySchema,
  viewResponseSchema,
} from './learning.schema.js';
import { createLibraryService } from './library.service.js';

export const learningRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const activity = createActivityService(app.prisma);
  const library = createLibraryService({ prisma: app.prisma, storage: app.storage });
  const security = [{ bearerAuth: [] }];
  const tags = ['learner tools'];
  const canRead = app.requirePermission('courses:read');
  const org = { tags, security, params: orgIdParamsSchema };
  const course = { tags, security, params: courseParamsSchema };
  const lesson = { tags, security, params: lessonParamsSchema };

  //Activity: resume, recent, history, stats
  app.post(
    '/courses/:courseId/lessons/:lessonId/view',
    { preHandler: [canRead], schema: { ...lesson, response: { 200: viewResponseSchema } } },
    async (request) =>
      activity.view(getTenant(request), request.params.courseId, request.params.lessonId),
  );

  app.put(
    '/courses/:courseId/lessons/:lessonId/position',
    {
      preHandler: [canRead],
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { ...lesson, body: positionBodySchema },
    },
    async (request, reply) => {
      await activity.heartbeat(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.body,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/recent',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: limitQuerySchema, response: { 200: recentSchema } },
    },
    async (request) => activity.recent(getTenant(request), request.query.limit),
  );

  app.get(
    '/me/continue',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: limitQuerySchema, response: { 200: continueSchema } },
    },
    async (request) => activity.continueLearning(getTenant(request), request.query.limit),
  );

  app.get(
    '/me/history',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: historyQuerySchema, response: { 200: historySchema } },
    },
    async (request) => activity.history(getTenant(request), request.query),
  );

  app.get(
    '/me/stats',
    { preHandler: [canRead], schema: { ...org, response: { 200: statsSchema } } },
    async (request) => activity.stats(getTenant(request)),
  );

  // Bookmarks

  app.put(
    '/courses/:courseId/bookmark',
    { preHandler: [canRead], schema: course },
    async (request, reply) => {
      await library.bookmarkCourse(getTenant(request), request.params.courseId);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/courses/:courseId/bookmark',
    { preHandler: [canRead], schema: course },
    async (request, reply) => {
      await library.unbookmarkCourse(getTenant(request), request.params.courseId);
      return reply.status(204).send();
    },
  );

  app.put(
    '/courses/:courseId/lessons/:lessonId/bookmark',
    { preHandler: [canRead], schema: lesson },
    async (request, reply) => {
      await library.bookmarkLesson(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
      );
      return reply.status(204).send();
    },
  );

  app.delete(
    '/courses/:courseId/lessons/:lessonId/bookmark',
    { preHandler: [canRead], schema: lesson },
    async (request, reply) => {
      await library.unbookmarkLesson(getTenant(request), request.params.lessonId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/bookmarks',
    { preHandler: [canRead], schema: { ...org, response: { 200: bookmarksSchema } } },
    async (request) => library.listBookmarks(getTenant(request)),
  );

  // Notes

  app.get(
    '/courses/:courseId/lessons/:lessonId/notes',
    { preHandler: [canRead], schema: { ...lesson, response: { 200: z.array(noteSchema) } } },
    async (request) =>
      library.listNotes(getTenant(request), request.params.courseId, request.params.lessonId),
  );

  app.post(
    '/courses/:courseId/lessons/:lessonId/notes',
    {
      preHandler: [canRead],
      schema: { ...lesson, body: noteBodySchema, response: { 201: noteSchema } },
    },
    async (request, reply) => {
      const note = await library.createNote(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.body,
      );
      return reply.status(201).send(note);
    },
  );

  app.patch(
    '/courses/:courseId/notes/:noteId',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: noteParamsSchema,
        body: updateNoteBodySchema,
        response: { 200: noteSchema },
      },
    },
    async (request) =>
      library.updateNote(
        getTenant(request),
        request.params.courseId,
        request.params.noteId,
        request.body,
      ),
  );

  app.delete(
    '/courses/:courseId/notes/:noteId',
    { preHandler: [canRead], schema: { tags, security, params: noteParamsSchema } },
    async (request, reply) => {
      await library.deleteNote(getTenant(request), request.params.courseId, request.params.noteId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/notes',
    {
      preHandler: [canRead],
      schema: { ...org, querystring: myNotesQuerySchema, response: { 200: myNotesSchema } },
    },
    async (request) => library.myNotes(getTenant(request), request.query),
  );

  // Resources

  app.get(
    '/courses/:courseId/resources',
    { preHandler: [canRead], schema: { ...course, response: { 200: resourcesSchema } } },
    async (request) => library.resources(getTenant(request), request.params.courseId),
  );
};
