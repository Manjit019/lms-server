import { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { createCoursesService } from "./courses.service.js";
import { orgIdParamsSchema } from "../organizations/organizations.schema.js";
import { coursePageSchema, courseParamsSchema, courseSchema, createCourseBodySchema, listCoursesQuerySchema, updateCourseBodySchema, updateStatusBodySchema } from "./courses.schema.js";
import { getTenant } from "../../plugins/tenant.js";


export const courseRoutes: FastifyPluginAsyncZod = async (app) => {
    app.addHook('onRequest',app.authenticate);

    const service = createCoursesService(app.prisma);
    const security = [{ bearerAuth: [] }];
    const tags = ["courses"];
  
    app.get(
      "/",
      {
        preHandler: [app.requirePermission("courses:read")],
        schema: {
          tags,
          security,
          params: orgIdParamsSchema,
          querystring: listCoursesQuerySchema,
          response: { 200: coursePageSchema },
        },
      },
      async (request) => service.list(getTenant(request), request.query),
    );

    app.post(
      "/",
      {
        preHandler: [app.requirePermission("courses:write")],
        schema: {
          tags,
          security,
          params: orgIdParamsSchema,
          body: createCourseBodySchema,
          response: { 201: courseSchema },
        },
      },
      async (request, reply) => {
        const course = await service.create(
          { ...getTenant(request), userId: request.user.sub },
          request.body,
        );
        return reply.status(201).send(course);
      },
    );

    app.get(
      "/:courseId",
      {
        preHandler: [app.requirePermission("courses:read")],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          response: { 200: courseSchema },
        },
      },
      async (request) =>
        service.get(getTenant(request), request.params.courseId),
    );

    app.patch(
      "/:courseId",
      {
        preHandler: [app.requirePermission("courses:write")],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          body: updateCourseBodySchema,
          response: { 200: courseSchema },
        },
      },
      async (request) =>
        service.update(
          getTenant(request),
          request.params.courseId,
          request.body,
        ),
    );

    app.patch(
      "/:courseId/status",
      {
        preHandler: [app.requirePermission("courses:publish")],
        schema: {
          tags,
          security,
          params: courseParamsSchema,
          body: updateStatusBodySchema,
          response: { 200: courseSchema },
        },
      },
      async (request) =>
        service.setStatus(
          getTenant(request),
          request.params.courseId,
          request.body.status,
        ),
    );

    app.delete(
      "/:courseId",
      {
        preHandler: [app.requirePermission("courses:delete")],
        schema: { tags, security, params: courseParamsSchema },
      },
      async (request, reply) => {
        await service.remove(getTenant(request), request.params.courseId);
        return reply.status(204).send();
      },
    );
}
