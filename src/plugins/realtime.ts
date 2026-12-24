import fp from 'fastify-plugin';
import { createRealtimeHub, type RealtimeHub } from '../modules/notifications/realtime.js';

declare module 'fastify' {
  interface FastifyInstance {
    realtime: RealtimeHub;
  }
}

export default fp(
  async (app) => {
    const hub = createRealtimeHub(app.redis, app.log);
    app.decorate('realtime', hub);
    app.addHook('onClose', async () => {
      await hub.close();
    });
  },
  { name: 'realtime', dependencies: ['redis'] },
);
