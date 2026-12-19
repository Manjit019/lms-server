import { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { OrgRole } from "../../generated/prisma/enums.js";
import { roleRank } from "../../shared/auth/permissions.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors/app-error.js";

const userSelect = { id: true, email: true, name: true } as const;

type MemberRow = {
  role: OrgRole;
  createdAt: Date;
  user: { id: string; email: string; name: string };
};

const toMember = (m: MemberRow) => ({
  userId: m.user.id,
  email: m.user.email,
  name: m.user.name,
  role: m.role,
  joinedAt: m.createdAt.toISOString(),
});

const hasCode = (err: unknown, code: string) =>
  (err as { code?: string }).code === code;

const rethrowTxConflict = (err: unknown): never => {
  if (hasCode(err, "P2034"))
    throw new ConflictError("Concurrent change, please retry");
  throw err;
};

const assertCanGrant = (actor: OrgRole, role: OrgRole) => {
  if (roleRank[role] > roleRank[actor]) {
    throw new ForbiddenError("You cannot grant a role higher than your own");
  }
};

const assertCanManage = (actor: OrgRole, target: OrgRole) => {
  if (roleRank[target] > roleRank[actor]) {
    throw new ForbiddenError(
      "You cannot manage a member with a higher role than yours",
    );
  }
};

async function assertAnotherOwner(tx: Prisma.TransactionClient, orgId: string) {
  const owners = await tx.membership.count({ where: { orgId, role: "OWNER" } });
  if (owners <= 1) {
    throw new ConflictError("An organization must keep at least one owner");
  }
}


export function createMembersService(prisma: PrismaClient) {
    const key = (orgId: string, userId: string) => ({
      orgId_userId: { orgId, userId },
    });

    return {
      async list(orgId: string) {
        const rows = await prisma.membership.findMany({
          where: { orgId },
          include: { user: { select: userSelect } },
          orderBy: { createdAt: "asc" },
        });
        return rows.map(toMember);
      },

      async add(
        actor: OrgRole,
        orgId: string,
        input: { email: string; role: OrgRole },
      ) {
        assertCanGrant(actor, input.role);

        const user = await prisma.user.findUnique({
          where: { email: input.email },
        });
        if (!user) throw new NotFoundError("No user found with that email");

        try {
          const row = await prisma.membership.create({
            data: { orgId, userId: user.id, role: input.role },
            include: { user: { select: userSelect } },
          });
          return toMember(row);
        } catch (err) {
          if (hasCode(err, "P2002"))
            throw new ConflictError("User is already a member");
          throw err;
        }
      },

      async changeRole(
        actor: OrgRole,
        orgId: string,
        userId: string,
        newRole: OrgRole,
      ) {
        assertCanGrant(actor, newRole);

        return prisma
          .$transaction(
            async (tx) => {
              const target = await tx.membership.findUnique({
                where: key(orgId, userId),
              });
              if (!target) throw new NotFoundError("Member not found");

              assertCanManage(actor, target.role);
              if (target.role === "OWNER" && newRole !== "OWNER") {
                await assertAnotherOwner(tx, orgId);
              }

              const row = await tx.membership.update({
                where: key(orgId, userId),
                data: { role: newRole },
                include: { user: { select: userSelect } },
              });
              return toMember(row);
            },
            { isolationLevel: "Serializable" },
          )
          .catch(rethrowTxConflict);
      },

      async remove(actor: OrgRole, orgId: string, userId: string) {
        await prisma
          .$transaction(
            async (tx) => {
              const target = await tx.membership.findUnique({
                where: key(orgId, userId),
              });
              if (!target) throw new NotFoundError("Member not found");

              assertCanManage(actor, target.role);
              if (target.role === "OWNER") await assertAnotherOwner(tx, orgId);

              await tx.membership.delete({ where: key(orgId, userId) });
            },
            { isolationLevel: "Serializable" },
          )
          .catch(rethrowTxConflict);
      },
    };
}