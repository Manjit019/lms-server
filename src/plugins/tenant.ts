import {type FastifyRequest } from "fastify";
import { OrgRole } from "../generated/prisma/enums.js";
import { hasPermission, type Permission } from "../shared/auth/permissions.js";
import fp from 'fastify-plugin';
import { ForbiddenError, NotFoundError } from "../shared/errors/app-error.js";

type Tenant = { orgId: string; role: OrgRole; userId:string };

declare module "fastify" {
  interface FastifyRequest {
    tenant: Tenant | null;
  }
  interface FastifyInstance {
    requirePermission: (
      permission: Permission,
    ) => (request: FastifyRequest) => Promise<void>;
  }
}

export function getTenant(request: FastifyRequest): Tenant {
  if (!request.tenant)
    throw new Error("requirePermission was not applied to this route");
  return request.tenant;
}

export default fp(
    async (app) => {
        app.decorateRequest('tenant',null);

        app.decorate("requirePermission", (permission: Permission) => {
          return async (request: FastifyRequest) => {
            const { orgId } = request.params as { orgId: string };

            const membership = await app.prisma.membership.findUnique({
              where: { orgId_userId: { orgId, userId: request.user.sub } },
            });

            if (!membership) throw new NotFoundError("Organization not found");
            if (!hasPermission(membership.role, permission))
              throw new ForbiddenError();

            request.tenant = { orgId, role: membership.role ,userId : request.user.sub};
          };
        });
    },
    {name : 'tenant', dependencies : ['db','auth']}
)