import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const readySchema = z.object({
  status: z.enum(["ok", "unavailable"]),
  checks: z.object({
    database: z.enum(["up", "down"]),
    redis: z.enum(["up", "down"]),
    storage: z.enum(["up", "down"]),
  }),
});

async function isUp(probe: () => Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      probe(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 2000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {

  app.get(
    "/live",
    {
      schema: {
        tags: ["health"],
        response: { 200: z.object({ status: z.literal("ok") }) },
      },
    },
    async () => ({ status: "ok" as const }),
  );

  app.get(
    "/ready",
    {
      schema: {
        tags: ["health"],
        response: { 200: readySchema, 503: readySchema },
      },
    },
    async (_request, reply) => {
      const [database, redis, storage] = await Promise.all([
        isUp(() => app.prisma.$queryRaw`SELECT 1`),
        isUp(() => app.redis.ping()),
        isUp(() => app.storage.ping()),
      ]);
      const ok = database && redis;

      return reply.status(ok ? 200 : 503).send({
        status: ok ? "ok" : "unavailable",
        checks: {
          database: database ? "up" : "down",
          redis: redis ? "up" : "down",
          storage: storage ? "up" : "down",
        },
      });
    },
  );
};
