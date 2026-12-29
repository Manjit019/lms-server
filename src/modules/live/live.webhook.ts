import type { FastifyPluginAsync } from 'fastify';
import { applyLiveWebhook } from './live.attendance.js';
import { parseRoomName } from './live.rooms.js';

// LiveKit posts raw JSON as application/webhook+json. The signature covers the exact
// bytes, so the body is kept as a string.
export const liveWebhookRoutes: FastifyPluginAsync = async (app) => {
  app.addContentTypeParser(
    'application/webhook+json',
    { parseAs: 'string' },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.post(
    '/webhooks/livekit',
    { config: { rateLimit: false }, schema: { hide: true } },
    async (request, reply) => {
      let event;
      try {
        event = await app.livekit.verifyWebhook(
          String(request.body ?? ''),
          request.headers.authorization,
        );
      } catch {
        return reply
          .status(401)
          .send({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook' } });
      }

      // The same event can arrive twice. Remember it for a day.
      const key = `livekit:webhook:${event.id}`;
      const fresh = await app.redis.set(key, '1', 'EX', 86_400, 'NX');
      if (!fresh) return reply.status(200).send({ ok: true });

      try {
        // A removed person can reconnect with an unexpired token. Remove them again.
        if (event.event === 'participant_joined' && event.identity && event.roomName) {
          const room = parseRoomName(event.roomName);
          if (
            room &&
            (await app.redis.sismember(`live:banned:${room.sessionId}`, event.identity)) === 1
          ) {
            await app.livekit
              .removeParticipant(event.roomName, event.identity)
              .catch(() => undefined);
            return reply.status(200).send({ ok: true });
          }
        }
        await applyLiveWebhook(app.prisma, event, app.redis);
      } catch (err) {
        await app.redis.del(key); // let LiveKit retry
        throw err;
      }
      return reply.status(200).send({ ok: true });
    },
  );
};
