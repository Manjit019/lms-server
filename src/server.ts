import { buildApp } from './app.js';
import { env } from './config/env.js';
import { assertProductionConfig } from './config/production-check.js';

assertProductionConfig();

const app = await buildApp();

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown('SIGINT').catch((error) => {
    app.log.error(error);
    process.exit(1);
  });
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM').catch((error) => {
    app.log.error(error);
    process.exit(1);
  });
});

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
