
import { PrismaClient} from '../generated/prisma/client.js'
import fp from 'fastify-plugin';
import {PrismaPg} from '@prisma/adapter-pg';
import { env } from '../config/env.js';

declare module 'fastify' {
    interface FastifyInstance {
        prisma : PrismaClient;
    }
}

export default fp(
    async (app) => {
        const adapter = new PrismaPg({connectionString : env.DATABASE_APP_URL});
        const prisma = new PrismaClient({adapter});

        await prisma.$connect();

        const [role] = await prisma.$queryRaw<
          { rolsuper: boolean; rolbypassrls: boolean }[]
        >`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
        if (!role || role.rolsuper || role.rolbypassrls) {
          throw new Error(
            "DATABASE_APP_URL must use a role without SUPERUSER or BYPASSRLS (row-level security would be skipped)",
          );
        }

        app.decorate('prisma',prisma);
        app.addHook('onClose', async () => {
            await prisma.$disconnect();
        });
    },
    { name : 'db'}
);