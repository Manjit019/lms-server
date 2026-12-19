import { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { createEnrollmentsService } from "./enrollments.service.js";
import { courseParamsSchema } from "../courses/courses.schema.js";
import { enrollBodySchema, enrollmentSchema, enrollmentUserParamsSchema, listEnrollmentsQuerySchema, myEnrollmentSchema, progressResponseSchema, rosterPageSchema, setProgressBodySchema } from "./enrollments.schema.js";
import { getTenant } from "../../plugins/tenant.js";
import { lessonParamsSchema } from "../curriculum/curriculum.schema.js";


export const enrollmentRoutes : FastifyPluginAsyncZod = async (app) => {
    app.addHook('onRequest',app.authenticate);

    const service = createEnrollmentsService(app.prisma);
    const security = [{ bearerAuth: [] }];
    const tags = ["enrollments"];
    const canRead = app.requirePermission("courses:read");
    const canViewRoster = app.requirePermission("enrollments:read");
    const canManage = app.requirePermission("enrollments:manage");
  

    //self services
    app.post(
      "/enroll",
      {
        preHandler: [canRead],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          response: { 200: enrollmentSchema, 201: enrollmentSchema },
        },
      },
      async (request, reply) => {
        const { created, view } = await service.enrollSelf(
          getTenant(request),
          request.params.courseId,
        );
        return reply.status(created ? 201 : 200).send(view);
      },
    );

    app.get(
      "/enrollments/me",
      {
        preHandler: [canRead],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          response: { 200: myEnrollmentSchema },
        },
      },
      async (request) =>
        service.getMine(getTenant(request), request.params.courseId),
    );

    app.delete(
      "/enrollments/me",
      {
        preHandler: [canRead],
        schema: { tags, security, params: courseParamsSchema },
      },
      async (request, reply) => {
        await service.dropSelf(getTenant(request), request.params.courseId);
        return reply.status(204).send();
      },
    );
    
    app.put(
      "/lessons/:lessonId/progress",
      {
        preHandler: [canRead],
        schema: {
          tags,
          security,
          params: lessonParamsSchema,
          body: setProgressBodySchema,
          response: { 200: progressResponseSchema },
        },
      },
      async (request) =>
        service.setProgress(
          getTenant(request),
          request.params.courseId,
          request.params.lessonId,
          request.body.completed,
        ),
    );

    //staff
    app.get(
      "/enrollments",
      {
        preHandler: [canViewRoster],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          querystring: listEnrollmentsQuerySchema,
          response: { 200: rosterPageSchema },
        },
      },
      async (request) =>
        service.list(
          getTenant(request),
          request.params.courseId,
          request.query,
        ),
    );

    app.post(
      "/enrollments",
      {
        preHandler: [canManage],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          body: enrollBodySchema,
          response: { 200: enrollmentSchema, 201: enrollmentSchema },
        },
      },
      async (request, reply) => {
        const { created, view } = await service.enrollMember(
          getTenant(request),
          request.params.courseId,
          request.body.userId,
        );
        return reply.status(created ? 201 : 200).send(view);
      },
    );

    app.delete(
      "/enrollments/:userId",
      {
        preHandler: [canManage],
        schema: { tags, security, params: enrollmentUserParamsSchema },
      },
      async (request, reply) => {
        await service.dropMember(
          getTenant(request),
          request.params.courseId,
          request.params.userId,
        );
        return reply.status(204).send();
      },
    );
}