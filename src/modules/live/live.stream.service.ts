import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { LiveStream, PrismaClient } from '../../generated/prisma/client.js';
import type { LiveKitService } from '../../infra/livekit/livekit.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import type { Ctx } from '../certificates/certificates.core.js';
import { resolveSettings, type SettingsOverrides } from '../settings/settings.registry.js';
import { activeKey, viewersKey, watchKey } from './live.attendance.js';
import { memberSession, staffSession } from './live.access.js';
import { rewritePlaylist } from './live.stream.hls.js';
import { roomName } from './live.rooms.js';

type Redis = FastifyInstance['redis'];

const TOKEN_SECONDS = 2 * 60 * 60;
const SEGMENT_URL_SECONDS = 10 * 60;
const PLAYLIST_CACHE_SECONDS = 2;
const ACTIVE_SECONDS = 8 * 60 * 60;
const CURRENT_WINDOW_MS = 30_000;
const MAX_STEP_MS = 10_000; // never credit more than this between two playlist requests

const tokenKey = (token: string) => `live:viewer:${token}`;
const playlistKey = (streamId: string) => `live:playlist:${streamId}`;
const speakersKey = (sessionId: string) => `live:speakers:${sessionId}`;

type ViewerGrant = {
  orgId: string;
  sessionId: string;
  streamId: string;
  userId: string;
  dir: string;
};

export function createStreamService(deps: {
  prisma: PrismaClient;
  livekit: LiveKitService;
  storage: StorageService;
  redis: Redis;
}) {
  const { prisma, livekit, storage, redis } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  const latest = (db: Db, sessionId: string) =>
    db.liveStream.findFirst({ where: { sessionId }, orderBy: { startedAt: 'desc' } });

  async function view(stream: LiveStream | null, staff: boolean) {
    if (!stream)
      return {
        status: 'OFFLINE' as const,
        streamId: null,
        startedAt: null,
        viewers: null,
        uniqueViewers: null,
        error: null,
      };
    const live =
      stream.status === 'STARTING' || stream.status === 'LIVE' || stream.status === 'ENDING';
    return {
      status: stream.status,
      streamId: stream.id,
      startedAt: stream.startedAt.toISOString(),
      viewers:
        staff && live
          ? await redis.zcount(viewersKey(stream.id), Date.now() - CURRENT_WINDOW_MS, '+inf')
          : null,
      uniqueViewers: staff && !live ? stream.uniqueViewers : null,
      error: staff ? stream.error : null,
    };
  }

  return {
    // Host controls

    start(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        if (session.status !== 'LIVE')
          throw new ConflictError('This session is not live right now');

        const org = await db.organization.findUnique({
          where: { id: ctx.orgId },
          select: { settings: true },
        });
        if (!resolveSettings((org?.settings ?? {}) as SettingsOverrides).live?.streamingEnabled) {
          throw new ForbiddenError('Streaming is turned off for this organization');
        }
        if (!livekit.recording)
          throw new AppError(
            503,
            'STREAMING_UNAVAILABLE',
            'Streaming is not configured on this server',
          );

        const current = await latest(db, sessionId);
        if (current && ['STARTING', 'LIVE', 'ENDING'].includes(current.status)) {
          throw new ConflictError('This session is already streaming');
        }

        const id = randomUUID();
        const dirKey = `orgs/${ctx.orgId}/streams/${sessionId}/${id}`;
        await db.liveStream.create({
          data: {
            id,
            orgId: ctx.orgId,
            sessionId,
            startedById: ctx.userId,
            dirKey,
            egressId: `pending:${id}`,
          },
        });

        try {
          const { egressId } = await livekit.startStream(roomName(ctx.orgId, sessionId), dirKey);
          await db.liveStream.update({ where: { id }, data: { egressId } });
        } catch (err) {
          await db.liveStream.update({
            where: { id },
            data: {
              status: 'FAILED',
              error: 'The streamer could not be started',
              endedAt: new Date(),
            },
          });
          if (err instanceof AppError) throw err;
          throw new AppError(503, 'STREAMING_UNAVAILABLE', 'The streamer could not be started');
        }
        await redis.set(activeKey(id), '1', 'EX', ACTIVE_SECONDS);
        return view(await db.liveStream.findUnique({ where: { id } }), true);
      });
    },

    stop(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        const stream = await latest(db, sessionId);
        if (!stream || (stream.status !== 'STARTING' && stream.status !== 'LIVE')) {
          throw new ConflictError('This session is not streaming');
        }
        if (stream.egressId.startsWith('pending:'))
          throw new ConflictError('The streamer is still starting');
        await livekit.stopRecording(stream.egressId); // stopping an egress job is the same call for any output
        return view(
          await db.liveStream.update({ where: { id: stream.id }, data: { status: 'ENDING' } }),
          true,
        );
      });
    },

    // Invite a learner into the interactive room of a broadcast
    addGuest(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        const enrolled = await db.enrollment.findFirst({
          where: { courseId: session.courseId, userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
          select: { id: true },
        });
        if (!enrolled) throw new NotFoundError('That person is not enrolled in this course');
        await redis.sadd(speakersKey(sessionId), userId);
        await redis.expire(speakersKey(sessionId), 24 * 60 * 60);
        return { ok: true as const };
      });
    },

    removeGuest(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        await redis.srem(speakersKey(sessionId), userId);
        try {
          await livekit.removeParticipant(roomName(ctx.orgId, sessionId), userId); // back to watching
        } catch {
          // Not in the room
        }
        return { ok: true as const };
      });
    },

    // Viewers

    status(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const { staff } = await memberSession(db, ctx, sessionId);
        return view(await latest(db, sessionId), staff);
      });
    },

    // Issues a viewer link for the playlist
    watch(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        await memberSession(db, ctx, sessionId);
        const stream = await latest(db, sessionId);
        if (!stream || (stream.status !== 'STARTING' && stream.status !== 'LIVE')) {
          throw new ConflictError('There is no live stream right now');
        }
        const token = randomBytes(24).toString('base64url');
        const grant: ViewerGrant = {
          orgId: ctx.orgId,
          sessionId,
          streamId: stream.id,
          userId: ctx.userId,
          dir: stream.dirKey,
        };
        await redis.set(tokenKey(token), JSON.stringify(grant), 'EX', TOKEN_SECONDS);
        return {
          playlistUrl: `/api/v1/live-stream/${token}/playlist.m3u8`,
          expiresInSeconds: TOKEN_SECONDS,
        };
      });
    },

    /** The playlist a player polls every few seconds. Authorized by the viewer link alone. */
    async playlist(token: string) {
      const raw = await redis.get(tokenKey(token));
      if (!raw) throw new NotFoundError('This viewer link has expired');
      const grant = JSON.parse(raw) as ViewerGrant;
      if (!(await redis.exists(activeKey(grant.streamId)))) {
        throw new AppError(410, 'STREAM_ENDED', 'This stream has ended');
      }

      // Presence and watch time: credit the gap since this viewer's previous request
      const now = Date.now();
      const last = await redis.zscore(viewersKey(grant.streamId), grant.userId);
      await redis.zadd(viewersKey(grant.streamId), now, grant.userId);
      await redis.expire(viewersKey(grant.streamId), ACTIVE_SECONDS);
      const step = last === null ? 0 : Math.min(Math.max(0, now - Number(last)), MAX_STEP_MS);
      await redis.hincrby(watchKey(grant.streamId), grant.userId, step);
      await redis.expire(watchKey(grant.streamId), ACTIVE_SECONDS);

      const cached = await redis.get(playlistKey(grant.streamId));
      if (cached) return cached;

      const source = await storage.getDownloadUrl(`${grant.dir}/live.m3u8`, {
        fileName: 'live.m3u8',
        contentType: 'application/vnd.apple.mpegurl',
        expiresInSeconds: 60,
      });
      const response = await fetch(source, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!response?.ok) {
        throw new AppError(
          503,
          'STREAM_NOT_READY',
          'The stream is starting. Try again in a few seconds.',
        );
      }
      const rewritten = await rewritePlaylist(await response.text(), (name) =>
        storage.getDownloadUrl(`${grant.dir}/${name}`, {
          fileName: name,
          contentType: 'video/mp2t',
          expiresInSeconds: SEGMENT_URL_SECONDS,
        }),
      );
      await redis.set(playlistKey(grant.streamId), rewritten, 'EX', PLAYLIST_CACHE_SECONDS);
      return rewritten;
    },
  };
}
