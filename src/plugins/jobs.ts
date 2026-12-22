import fp from "fastify-plugin";
import { env } from "../config/env.js";
import {
  createJobs,
  createMemoryJobs,
  type Jobs,
} from "../infra/queue/queues.js";

declare module "fastify" {
  interface FastifyInstance {
    jobs: Jobs;
  }
}

export default fp(
  async (app) => {
    if (!env.JOBS_ENABLED) {
      app.decorate("jobs", createMemoryJobs());
      return;
    }
    const jobs = createJobs();
    app.decorate("jobs", jobs);
    app.addHook("onClose", async () => {
      await jobs.close();
    });
  },
  { name: "jobs" },
);
