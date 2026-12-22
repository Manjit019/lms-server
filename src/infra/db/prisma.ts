import { env } from "../../config/env.js";
import { PrismaClient } from "../../generated/prisma/client.js";
import {PrismaPg} from '@prisma/adapter-pg';

export async function createPrisma(){
    const prisma = new PrismaClient({
        adapter : new PrismaPg({
            connectionString : env.DATABASE_APP_URL
        })
    });

    await prisma.$connect();

    const [role] = await prisma.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    if(!role || role.rolsuper || role.rolbypassrls){
        await prisma.$disconnect();
        throw new Error(
          "DATABASE_APP_URL must use a role without SUPERUSER or BYPASSRLS (row-level security would be skipped)",
        );
    }

    return prisma;
}