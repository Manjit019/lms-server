import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { getTenant } from "../../plugins/tenant.js";
import {
  lessonParamsSchema,
  sectionParamsSchema,
} from "../curriculum/curriculum.schema.js";
import {
  attemptParamsSchema,
  attemptResultSchema,
  attemptStartSchema,
  attemptSummarySchema,
  createQuizBodySchema,
  questionBodySchema,
  questionParamsSchema,
  staffQuestionSchema,
  staffQuizSchema,
  submitBodySchema,
  updateQuizBodySchema,
} from "./quizzes.schema.js";
import { createQuizzesService } from "./quizzes.service.js";

export const quizRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("onRequest", app.authenticate);

  const service = createQuizzesService(app.prisma);
  const security = [{ bearerAuth: [] }];
  const tags = ["quizzes"];
  const canRead = app.requirePermission("courses:read");
  const canWrite = app.requirePermission("courses:write");


//staff
  app.post(
    "/sections/:sectionId/quizzes",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: sectionParamsSchema,
        body: createQuizBodySchema,
        response: { 201: staffQuizSchema },
      },
    },
    async (request, reply) => {
      const quiz = await service.createQuiz(
        getTenant(request),
        request.params.courseId,
        request.params.sectionId,
        request.body,
      );
      return reply.status(201).send(quiz);
    },
  );

  app.get(
    "/lessons/:lessonId/quiz",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        response: { 200: staffQuizSchema },
      },
    },
    async (request) =>
      service.getForStaff(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
      ),
  );

  app.patch(
    "/lessons/:lessonId/quiz",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        body: updateQuizBodySchema,
        response: { 200: staffQuizSchema },
      },
    },
    async (request) =>
      service.updateSettings(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.body,
      ),
  );

  app.post(
    "/lessons/:lessonId/quiz/questions",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        body: questionBodySchema,
        response: { 201: staffQuestionSchema },
      },
    },
    async (request, reply) => {
      const question = await service.addQuestion(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.body,
      );
      return reply.status(201).send(question);
    },
  );

  app.put(
    "/lessons/:lessonId/quiz/questions/:questionId",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: questionParamsSchema,
        body: questionBodySchema,
        response: { 200: staffQuestionSchema },
      },
    },
    async (request) =>
      service.replaceQuestion(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.params.questionId,
        request.body,
      ),
  );

  app.delete(
    "/lessons/:lessonId/quiz/questions/:questionId",
    {
      preHandler: [canWrite],
      schema: { tags, security, params: questionParamsSchema },
    },
    async (request, reply) => {
      await service.deleteQuestion(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.params.questionId,
      );
      return reply.status(204).send();
    },
  );

  // Learners 

  app.post(
    "/lessons/:lessonId/quiz/attempts",
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        response: { 200: attemptStartSchema, 201: attemptStartSchema },
      },
    },
    async (request, reply) => {
      const { created, view } = await service.start(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
      );
      return reply.status(created ? 201 : 200).send(view);
    },
  );

  app.get(
    "/lessons/:lessonId/quiz/attempts",
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        response: { 200: z.array(attemptSummarySchema) },
      },
    },
    async (request) =>
      service.myAttempts(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
      ),
  );

  app.post(
    "/lessons/:lessonId/quiz/attempts/:attemptId/submit",
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: attemptParamsSchema,
        body: submitBodySchema,
        response: { 200: attemptResultSchema },
      },
    },
    async (request) =>
      service.submit(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
        request.params.attemptId,
        request.body.answers,
      ),
  );
};
