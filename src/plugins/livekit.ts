import fp from 'fastify-plugin';
import {
  createDisabledLiveKit,
  createFakeLiveKit,
  createLiveKit,
  type LiveKitService,
} from '../infra/livekit/livekit.js';
import { env } from '../config/env.js';

declare module 'fastify' {
  interface FastifyInstance {
    livekit: LiveKitService;
  }
}

export default fp(
  async (app) => {
    let service: LiveKitService;
    if (env.NODE_ENV === 'test') {
      service = createFakeLiveKit();
    } else if (env.LIVEKIT_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET) {
      service = createLiveKit({
        url: env.LIVEKIT_URL,
        apiKey: env.LIVEKIT_API_KEY,
        apiSecret: env.LIVEKIT_API_SECRET,
      });
    } else {
      service = createDisabledLiveKit();
      app.log.warn('LiveKit is not configured: Live classes are disabled');
    }
    app.decorate('livekit', service);
  },
  { name: 'livekit' },
);
