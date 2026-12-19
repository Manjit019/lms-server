import { Organization, PrismaClient } from "../../generated/prisma/client.js";
import { ConflictError, NotFoundError } from "../../shared/errors/app-error.js";


const toOrg = (o: Organization) => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  createdAt: o.createdAt.toISOString(),
});

export function createOrganizationsService(prisma: PrismaClient) {
    return {
      async create(userId: string, input: { name: string; slug: string }) {
        try {
          const org = await prisma.organization.create({
            data: {
              name: input.name,
              slug: input.slug,
              memberships: { create: { userId, role: "OWNER" } },
            },
          });
          return { ...toOrg(org), role: "OWNER" as const };
        } catch (err) {
          if ((err as { code?: string }).code === "P2002") {
            throw new ConflictError("That slug is already taken");
          }
          throw err;
        }
      },

      async listForUser(userId: string) {
        const memberships = await prisma.membership.findMany({
          where: { userId },
          include: { org: true },
          orderBy: { createdAt: "asc" },
        });
        return memberships.map((m) => ({ ...toOrg(m.org), role: m.role }));
      },

      async getById(orgId: string) {
        const org = await prisma.organization.findUnique({
          where: { id: orgId },
        });
        if (!org) throw new NotFoundError("Organization not found");
        return toOrg(org);
      },
    };
}