import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getTenant } from '../../plugins/tenant.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import {
  addMembersBodySchema,
  createGroupBodySchema,
  groupMemberParamsSchema,
  groupMembersSchema,
  groupParamsSchema,
  groupSchema,
  listMembersQuerySchema,
  updateGroupBodySchema,
} from './groups.schema.js';
import { createGroupsService } from './groups.service.js';

export const groupRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  const service = createGroupsService(app.prisma);
  const security = [{ bearerAuth: [] }];
  const tags = ['groups'];
  const canRead = app.requirePermission('org:read');
  const canView = app.requirePermission('members:read');
  const canManage = app.requirePermission('members:manage');

  app.get(
    '/groups',
    {
      preHandler: [canView],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        response: { 200: z.array(groupSchema) },
      },
    },
    async (request) => service.list(getTenant(request)),
  );

  app.post(
    '/groups',
    {
      preHandler: [canManage],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        body: createGroupBodySchema,
        response: { 201: groupSchema },
      },
    },
    async (request, reply) => {
      const group = await service.create(getTenant(request), request.body);
      return reply.status(201).send(group);
    },
  );

  app.patch(
    '/groups/:groupId',
    {
      preHandler: [canManage],
      schema: {
        tags,
        security,
        params: groupParamsSchema,
        body: updateGroupBodySchema,
        response: { 200: groupSchema },
      },
    },
    async (request) => service.update(getTenant(request), request.params.groupId, request.body),
  );

  app.delete(
    '/groups/:groupId',
    { preHandler: [canManage], schema: { tags, security, params: groupParamsSchema } },
    async (request, reply) => {
      await service.remove(getTenant(request), request.params.groupId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/groups/:groupId/members',
    {
      preHandler: [canView],
      schema: {
        tags,
        security,
        params: groupParamsSchema,
        querystring: listMembersQuerySchema,
        response: { 200: groupMembersSchema },
      },
    },
    async (request) =>
      service.listMembers(getTenant(request), request.params.groupId, request.query),
  );

  app.post(
    '/groups/:groupId/members',
    {
      preHandler: [canManage],
      schema: { tags, security, params: groupParamsSchema, body: addMembersBodySchema },
    },
    async (request, reply) => {
      await service.addMembers(getTenant(request), request.params.groupId, request.body.userIds);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/groups/:groupId/members/:userId',
    { preHandler: [canManage], schema: { tags, security, params: groupMemberParamsSchema } },
    async (request, reply) => {
      await service.removeMember(getTenant(request), request.params.groupId, request.params.userId);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/groups',
    {
      preHandler: [canRead],
      schema: {
        tags,
        security,
        params: orgIdParamsSchema,
        response: { 200: z.array(groupSchema) },
      },
    },
    async (request) => service.myGroups(getTenant(request)),
  );
};
