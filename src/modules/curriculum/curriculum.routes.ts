import { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { createCurriculumService } from "./curriculum.service.js";
import { courseParamsSchema } from "../courses/courses.schema.js";
import { createLessonBodySchema, lessonParamsSchema, lessonSchema, outlineSchema, reorderBodySchema, sectionBodySchema, sectionParamsSchema, sectionSchema, updateLessonBodySchema } from "./curriculum.schema.js";
import { getTenant } from "../../plugins/tenant.js";


export const curriculumRoutes : FastifyPluginAsyncZod = async (app) => {
    app.addHook('onRequest', app.authenticate);

    const service = createCurriculumService(app.prisma);
    const security = [{ bearerAuth: [] }];
    const tags = ["curriculum"];
    const canRead = app.requirePermission("courses:read");
    const canWrite = app.requirePermission("courses:write");

    app.get(
      "/outline",
      {
        preHandler: [canRead],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          response: { 200: outlineSchema },
        },
      },
      async (request) =>
        service.outline(getTenant(request), request.params.courseId),
    );

    app.post(
      "/sections",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          body: sectionBodySchema,
          response: { 201: sectionSchema },
        },
      },
      async (request, reply) => {
        const section = await service.createSection(
          getTenant(request),
          request.params.courseId,
          request.body,
        );
        return reply.status(201).send(section);
      },
    );

    app.put(
      "/sections/order",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          body: reorderBodySchema,
        },
      },
      async (request, reply) => {
        await service.reorderSections(
          getTenant(request),
          request.params.courseId,
          request.body.ids,
        );
        return reply.status(204).send();
      },
    );

    app.patch(
      "/sections/:sectionId",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: sectionParamsSchema,
          body: sectionBodySchema,
          response: { 200: sectionSchema },
        },
      },
      async (request) =>
        service.renameSection(
          getTenant(request),
          request.params.courseId,
          request.params.sectionId,
          request.body,
        ),
    );

    app.delete(
      "/sections/:sectionId",
      {
        preHandler: [canWrite],
        schema: { tags, security, params: sectionParamsSchema },
      },
      async (request, reply) => {
        await service.deleteSection(
          getTenant(request),
          request.params.courseId,
          request.params.sectionId,
        );
        return reply.status(204).send();
      },
    );

    app.post(
      "/sections/:sectionId/lessons",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: sectionParamsSchema,
          body: createLessonBodySchema,
          response: { 201: lessonSchema },
        },
      },
      async (request, reply) => {
        const lesson = await service.createLesson(
          getTenant(request),
          request.params.courseId,
          request.params.sectionId,
          request.body,
        );
        return reply.status(201).send(lesson);
      },
    );

    app.put(
      "/sections/:sectionId/lessons/order",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: sectionParamsSchema,
          body: reorderBodySchema,
        },
      },
      async (request, reply) => {
        await service.reorderLessons(
          getTenant(request),
          request.params.courseId,
          request.params.sectionId,
          request.body.ids,
        );
        return reply.status(204).send();
      },
    );
    

    app.get(
      "/lessons/:lessonId",
      {
        preHandler: [canRead],
        schema: {
          tags,
          security,
          params: lessonParamsSchema,
          response: { 200: lessonSchema },
        },
      },
      async (request) =>
        service.getLesson(
          getTenant(request),
          request.params.courseId,
          request.params.lessonId,
        ),
    );

    app.patch(
      "/lessons/:lessonId",
      {
        preHandler: [canWrite],
        schema: {
          tags,
          security,
          params: lessonParamsSchema,
          body: updateLessonBodySchema,
          response: { 200: lessonSchema },
        },
      },
      async (request) =>
        service.updateLesson(
          getTenant(request),
          request.params.courseId,
          request.params.lessonId,
          request.body,
        ),
    );

    app.delete(
      "/lessons/:lessonId",
      {
        preHandler: [canWrite],
        schema: { tags, security, params: lessonParamsSchema },
      },
      async (request, reply) => {
        await service.deleteLesson(
          getTenant(request),
          request.params.courseId,
          request.params.lessonId,
        );
        return reply.status(204).send();
      },
    );
}