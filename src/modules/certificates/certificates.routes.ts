import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getTenant } from '../../plugins/tenant.js';
import { getOrgSettings } from '../settings/settings.access.js';
import { withTenant } from '../../shared/db/tenant.js';
import { createCertificatesService } from './certificates.service.js';
import {
  certificateListSchema,
  certificatePageSchema,
  certificateParamsSchema,
  certificateSchema,
  configBodySchema,
  configSchema,
  courseParamsSchema,
  createTemplateBodySchema,
  issueBodySchema,
  listQuerySchema,
  orgIdParamsSchema,
  pdfUrlSchema,
  revokeBodySchema,
  templateParamsSchema,
  templateSchema,
  updateTemplateBodySchema,
} from './certificates.schema.js';
import { createTemplatesService } from './templates.service.js';
import { auditMeta, recordAudit } from '../audit/audit.js';

export const certificateRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const certificates = createCertificatesService({
    prisma: app.prisma,
    storage: app.storage,
    log: app.log,
  });
  const templates = createTemplatesService(app.prisma);

  const security = [{ bearerAuth: [] }];
  const tags = ['certificates'];
  const canRead = app.requirePermission('org:read');
  const canManage = app.requirePermission('certificates:manage');
  const canIssue = app.requirePermission('certificates:issue');
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

  const org = { tags, security, params: orgIdParamsSchema };
  const course = { tags, security, params: courseParamsSchema };
  const certificate = { tags, security, params: certificateParamsSchema };

  // Templates (administrators)

  app.get(
    '/certificate-templates',
    {
      preHandler: [canIssue],
      schema: { ...org, response: { 200: z.array(templateSchema) } },
    },
    async (request) => templates.list(getTenant(request)),
  );

  app.post(
    '/certificate-templates',
    {
      preHandler: [canManage],
      schema: { ...org, body: createTemplateBodySchema, response: { 201: templateSchema } },
    },
    async (request, reply) => {
      const created = await templates.create(getTenant(request), request.body);
      return reply.status(201).send(created);
    },
  );

  app.patch(
    '/certificate-templates/:templateId',
    {
      preHandler: [canManage],
      schema: {
        tags,
        security,
        params: templateParamsSchema,
        body: updateTemplateBodySchema,
        response: { 200: templateSchema },
      },
    },
    async (request) =>
      templates.update(getTenant(request), request.params.templateId, request.body),
  );

  app.delete(
    '/certificate-templates/:templateId',
    { preHandler: [canManage], schema: { tags, security, params: templateParamsSchema } },
    async (request, reply) => {
      await templates.remove(getTenant(request), request.params.templateId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/certificate-templates/:templateId/preview',
    {
      preHandler: [canManage],
      config: limit(20),
      schema: { tags, security, params: templateParamsSchema },
    },
    async (request, reply) => {
      const ctx = getTenant(request);
      const template = await templates.get(ctx, request.params.templateId);
      const org = await app.prisma.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { name: true },
      });
      const settings = await withTenant(app.prisma, ctx.orgId, (db) =>
        getOrgSettings(db, ctx.orgId),
      );
      const pdf = await certificates.previewPdf(
        template,
        org.name,
        settings?.branding?.primaryColor as string,
      );
      return reply
        .type('application/pdf')
        .header('content-disposition', 'inline; filename="certificate-preview.pdf"')
        .send(pdf);
    },
  );

  // Course setup and issuing (instructors of the course, administrators)

  app.get(
    '/courses/:courseId/certificate',
    {
      preHandler: [canIssue],
      schema: { ...course, response: { 200: configSchema } },
    },
    async (request) => certificates.getConfig(getTenant(request), request.params.courseId),
  );

  app.put(
    '/courses/:courseId/certificate',
    {
      preHandler: [canIssue],
      schema: { ...course, body: configBodySchema, response: { 200: configSchema } },
    },
    async (request) =>
      certificates.setConfig(getTenant(request), request.params.courseId, request.body),
  );

  app.delete(
    '/courses/:courseId/certificate',
    { preHandler: [canIssue], schema: course },
    async (request, reply) => {
      await certificates.removeConfig(getTenant(request), request.params.courseId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/courses/:courseId/certificates',
    {
      preHandler: [canIssue],
      schema: { ...course, querystring: listQuerySchema, response: { 200: certificatePageSchema } },
    },
    async (request) =>
      certificates.listForCourse(getTenant(request), request.params.courseId, request.query),
  );

  app.post(
    '/courses/:courseId/certificates',
    {
      preHandler: [canIssue],
      config: limit(30),
      schema: { ...course, body: issueBodySchema, response: { 201: certificateSchema } },
    },
    async (request, reply) => {
      const issued = await certificates.issueManually(
        getTenant(request),
        request.params.courseId,
        request.body,
      );
      return reply.status(201).send(issued);
    },
  );

  app.post(
    '/certificates/:certificateId/revoke',
    {
      preHandler: [canIssue],
      schema: { ...certificate, body: revokeBodySchema },
    },
    async (request, reply) => {
      await certificates.revoke(
        getTenant(request),
        request.params.certificateId,
        request.body.reason,
      );
      await recordAudit(app.prisma, {
        ...auditMeta(request),
        orgId: request.params.orgId,
        action: 'certificate.revoked',
        targetType: 'user',
        targetId: request.params.certificateId,
      });
      return reply.status(204).send();
    },
  );

  //Holders

  app.get(
    '/me/certificates',
    { preHandler: [canRead], schema: { ...org, response: { 200: certificateListSchema } } },
    async (request) => certificates.listMine(getTenant(request)),
  );

  app.get(
    '/certificates/:certificateId',
    { preHandler: [canRead], schema: { ...certificate, response: { 200: certificateSchema } } },
    async (request) => certificates.get(getTenant(request), request.params.certificateId),
  );

  app.get(
    '/certificates/:certificateId/pdf',
    {
      preHandler: [canRead],
      config: limit(20),
      schema: { ...certificate, response: { 200: pdfUrlSchema } },
    },
    async (request) => certificates.pdfUrl(getTenant(request), request.params.certificateId),
  );
};
