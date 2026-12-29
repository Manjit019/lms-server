import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getTenant } from '../../plugins/tenant.js';
import { withTenant } from '../../shared/db/tenant.js';
import { toPage } from '../../shared/pagination.js';
import { auditPageSchema, auditQuerySchema, orgIdParamsSchema } from './audit.schema.js';

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', app.authenticate);

  app.get(
    '/audit-log',
    {
      preHandler: [app.requirePermission('audit:read')],
      schema: {
        tags: ['audit'],
        security: [{ bearerAuth: [] }],
        params: orgIdParamsSchema,
        querystring: auditQuerySchema,
        response: { 200: auditPageSchema },
      },
    },
    async (request) => {
      const { orgId } = getTenant(request);
      const query = request.query;

      return withTenant(app.prisma, orgId, async (db) => {
        const rows = await db.auditLog.findMany({
          where: {
            orgId,
            ...(query.action && { action: { startsWith: query.action } }),
            ...(query.actorId && { actorId: query.actorId }),
          },
          orderBy: { id: 'desc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
        });
        const page = toPage(rows, query.limit);

        const actorIds = [...new Set(page.items.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
        const actors = await db.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true },
        });
        const names = new Map(actors.map((a) => [a.id, a.name]));

        return {
          items: page.items.map((r) => ({
            id: r.id,
            action: r.action,
            actorId: r.actorId,
            actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
            targetType: r.targetType,
            targetId: r.targetId,
            ip: r.ip,
            userAgent: r.userAgent,
            metadata: r.metadata as Record<string, unknown>,
            createdAt: r.createdAt.toISOString(),
          })),
          nextCursor: page.nextCursor,
        };
      });
    },
  );
};
