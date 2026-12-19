import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { getTenant } from "../../plugins/tenant.js";
import { BadRequestError } from "../../shared/errors/app-error.js";
import { lessonParamsSchema } from "../curriculum/curriculum.schema.js";
import {
  attachmentParamsSchema,
  attachmentSchema,
  downloadSchema,
} from "./attachments.schema.js";
import { createAttachmentsService } from "./attachments.service.js";


export const attachmentRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook("onRequest", app.authenticate);

  const service = createAttachmentsService(app.prisma, app.storage, app.log);
  const security = [{ bearerAuth: [] }];
  const tags = ["attachments"];
  const canRead = app.requirePermission("courses:read");
  const canWrite = app.requirePermission("courses:write");

  app.get(
    "/lessons/:lessonId/attachments",
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        response: { 200: z.array(attachmentSchema) },
      },
    },
    async (request) =>
      service.list(
        getTenant(request),
        request.params.courseId,
        request.params.lessonId,
      ),
  );

  app.post(
    "/lessons/:lessonId/attachments",
    {
      preHandler: [canWrite],
      schema: {
        tags,
        security,
        params: lessonParamsSchema,
        consumes: ["multipart/form-data"],
        response: { 201: attachmentSchema },
      },
    },
    async (request, reply) => {
      const file = await request.file();
      if (!file)
        throw new BadRequestError('Attach a file in the "file" form field');

      const attachment = await service.upload(
        { ...getTenant(request), userId: request.user.sub },
        request.params.courseId,
        request.params.lessonId,
        {
          stream: file.file,
          fileName: file.filename,
          contentType: file.mimetype,
        },
      );
      return reply.status(201).send(attachment);
    },
  );

  app.get(
    "/attachments/:attachmentId/download",
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: attachmentParamsSchema,
        response: { 200: downloadSchema },
      },
    },
    async (request) =>
      service.downloadUrl(
        getTenant(request),
        request.params.courseId,
        request.params.attachmentId,
      ),
  );

  app.delete(
    "/attachments/:attachmentId",
    {
      preHandler: [canWrite],
      schema: { tags, security, params: attachmentParamsSchema },
    },
    async (request, reply) => {
      await service.remove(
        getTenant(request),
        request.params.courseId,
        request.params.attachmentId,
      );
      return reply.status(204).send();
    },
  );
};