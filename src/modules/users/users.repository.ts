import type { PrismaClient, User } from "../../generated/prisma/client.js";
import type { PublicUser } from "./users.schema.js";

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    status: user.status,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

export function createUsersRepository(prisma: PrismaClient) {
  return {
    findByEmail: (email: string) =>
      prisma.user.findUnique({ where: { email } }),
    findById: (id: string) => prisma.user.findUnique({ where: { id } }),
    create: (data: { email: string; passwordHash: string; name: string }) =>
      prisma.user.create({ data }),
  };
}
