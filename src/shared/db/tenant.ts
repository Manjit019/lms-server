import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";


export type Db = Prisma.TransactionClient;


export function withTenant<T>(
  prisma: PrismaClient,
  orgId: string,
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
    return fn(tx);
  });
}
