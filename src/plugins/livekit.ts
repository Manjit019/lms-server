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
        recording:
          env.EGRESS_S3_ENDPOINT &&
          env.EGRESS_S3_BUCKET &&
          env.EGRESS_S3_ACCESS_KEY &&
          env.EGRESS_S3_SECRET
            ? {
                endpoint: env.EGRESS_S3_ENDPOINT,
                bucket: env.EGRESS_S3_BUCKET,
                accessKey: env.EGRESS_S3_ACCESS_KEY,
                secret: env.EGRESS_S3_SECRET,
                region: env.EGRESS_S3_REGION,
              }
            : undefined,
      });
    } else {
      service = createDisabledLiveKit();
      app.log.warn('LiveKit is not configured: Live classes are disabled');
    }
    app.decorate('livekit', service);
  },
  { name: 'livekit' },
);
