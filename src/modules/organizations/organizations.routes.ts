import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createOrganizationsService } from './organizations.service.js';
import { createMembersService } from './members.service.js';
import {
  addMemberBodySchema,
  createOrgBodySchema,
  memberParamsSchema,
  memberSchema,
  myOrgSchema,
  orgIdParamsSchema,
  orgSchema,
  updateMemberBodySchema,
} from './organizations.schema.js';
import { z } from 'zod';
import { getTenant } from '../../plugins/tenant.js';
import { auditMeta, recordAudit } from '../audit/audit.js';

export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const orgs = createOrganizationsService(app.prisma);
  const members = createMembersService(app.prisma);
  const security = [{ bearerAuth: [] }];
  const tags = ['organizations'];

  app.post(
    '/',
    {
      schema: {
        tags,
        security,
        body: createOrgBodySchema,
        response: { 201: myOrgSchema },
      },
    },
    async (request, reply) => {
      const org = await orgs.create(request.user.sub, request.body);
      return reply.status(201).send(org);
    },
  );

  app.get(
    '/',
    { schema: { tags, security, response: { 200: z.array(myOrgSchema) } } },
    async (request) => orgs.listForUser(request.user.sub),
  );

  app.get(
    '/:orgId',
    {
      preHandler: [app.requirePermission('org:read')],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        response: { 200: orgSchema },
      },
    },
    async (request) => orgs.getById(request.params.orgId),
  );

  app.get(
    '/:orgId/members',
    {
      preHandler: [app.requirePermission('members:read')],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        response: { 200: z.array(memberSchema) },
      },
    },
    async (request) => members.list(request.params.orgId),
  );

  app.post(
    '/:orgId/members',
    {
      preHandler: [app.requirePermission('members:manage')],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        body: addMemberBodySchema,
        response: { 201: memberSchema },
      },
    },
    async (request, reply) => {
      const member = await members.add(getTenant(request).role, request.params.orgId, request.body);
      await recordAudit(app.prisma, {
        ...auditMeta(request),
        orgId: request.params.orgId,
        action: 'member.added',
        targetType: 'user',
        targetId: member.userId,
        metadata: { role: member.role },
      });
      return reply.status(201).send(member);
    },
  );

  app.patch(
    '/:orgId/members/:userId',
    {
      preHandler: [app.requirePermission('members:manage')],
      schema: {
        tags,
        security,
        params: memberParamsSchema,
        body: updateMemberBodySchema,
        response: { 200: memberSchema },
      },
    },
    async (request) => {
      const member = await members.changeRole(
        getTenant(request).role,
        request.params.orgId,
        request.params.userId,
        request.body.role,
      );
      await recordAudit(app.prisma, {
        ...auditMeta(request),
        orgId: request.params.orgId,
        action: 'member.role_changed',
        targetType: 'user',
        targetId: request.params.userId,
        metadata: { role: member.role },
      });
      return member;
    },
  );

  app.delete(
    '/:orgId/members/:userId',
    {
      preHandler: [app.requirePermission('members:manage')],
      schema: { tags, security, params: memberParamsSchema },
    },
    async (request, reply) => {
      await members.remove(getTenant(request).role, request.params.orgId, request.params.userId);
      await recordAudit(app.prisma, {
        ...auditMeta(request),
        orgId: request.params.orgId,
        action: 'member.removed',
        targetType: 'user',
        targetId: request.params.userId,
      });
      return reply.status(204).send();
    },
  );
};
