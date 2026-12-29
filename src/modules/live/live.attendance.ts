import type { PrismaClient } from '../../generated/prisma/client.js';
import type { LiveWebhook } from '../../infra/livekit/livekit.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { parseRoomName, UUID_RE } from './live.rooms.js';
import type { FastifyInstance } from 'fastify';

type Redis = FastifyInstance['redis'];

type EgressUpdate = NonNullable<LiveWebhook['egress']>;

export const watchKey = (streamId: string) => `live:watch:${streamId}`; // userId -> watched milliseconds
export const viewersKey = (streamId: string) => `live:viewers:${streamId}`; // userId -> last seen (ms)
export const activeKey = (streamId: string) => `live:stream:active:${streamId}`;

// Writes people who watched the stream into the attendance table, then clears the counters
async function flushViewers(
  db: Db,
  redis: Redis | undefined,
  streamId: string,
  sessionId: string,
  orgId: string,
  at: Date,
) {
  if (!redis) return 0;
  const watched = await redis.hgetall(watchKey(streamId));
  let viewers = 0;
  for (const [userId, ms] of Object.entries(watched)) {
    if (!UUID_RE.test(userId)) continue;
    viewers += 1;
    const seconds = Math.floor(Number(ms) / 1000);
    const existing = await db.liveAttendance.findUnique({
      where: { sessionId_userId: { sessionId, userId } },
    });
    if (!existing) {
      await db.liveAttendance.create({
        data: {
          orgId,
          sessionId,
          userId,
          firstJoinedAt: at,
          lastLeftAt: at,
          totalSeconds: seconds,
          joinCount: 1,
        },
      });
    } else {
      await db.liveAttendance.update({
        where: { id: existing.id },
        data: {
          totalSeconds: { increment: seconds },
          lastLeftAt: at,
          ...(existing.joinCount === 0 && { joinCount: 1 }),
        },
      });
    }
  }
  await redis.del(watchKey(streamId), viewersKey(streamId), activeKey(streamId));
  return viewers;
}

// Moves a recording or stream forward, never backwards, as LiveKit reports on the egress job
async function applyEgress(
  db: Db,
  redis: Redis | undefined,
  session: { id: string; orgId: string },
  egress: EgressUpdate,
  at: Date,
) {
  const failed = ['FAILED', 'ABORTED', 'LIMIT_REACHED'].includes(egress.status);

  const recording = await db.liveRecording.findUnique({ where: { egressId: egress.id } });
  if (recording) {
    if (recording.status === 'READY' || recording.status === 'FAILED') return;
    if (egress.status === 'ACTIVE' && recording.status === 'STARTING') {
      await db.liveRecording.update({ where: { id: recording.id }, data: { status: 'RECORDING' } });
    } else if (egress.status === 'ENDING') {
      await db.liveRecording.update({
        where: { id: recording.id },
        data: { status: 'PROCESSING' },
      });
    } else if (egress.status === 'COMPLETE') {
      await db.liveRecording.update({
        where: { id: recording.id },
        data: {
          status: 'READY',
          endedAt: at,
          durationSeconds: egress.durationSeconds,
          sizeBytes: egress.sizeBytes === null ? null : BigInt(egress.sizeBytes),
        },
      });
    } else if (failed) {
      await db.liveRecording.update({
        where: { id: recording.id },
        data: {
          status: 'FAILED',
          endedAt: at,
          error: (egress.error ?? egress.status).slice(0, 300),
        },
      });
    }
    return;
  }

  const stream = await db.liveStream.findUnique({ where: { egressId: egress.id } });
  if (!stream || stream.status === 'ENDED' || stream.status === 'FAILED') return;

  if (egress.status === 'ACTIVE' && stream.status === 'STARTING') {
    await db.liveStream.update({ where: { id: stream.id }, data: { status: 'LIVE' } });
  } else if (egress.status === 'ENDING') {
    await db.liveStream.update({ where: { id: stream.id }, data: { status: 'ENDING' } });
  } else if (egress.status === 'COMPLETE' || failed) {
    const viewers = await flushViewers(db, redis, stream.id, session.id, session.orgId, at);
    await db.liveStream.update({
      where: { id: stream.id },
      data: {
        status: failed ? 'FAILED' : 'ENDED',
        endedAt: at,
        uniqueViewers: viewers,
        ...(failed && { error: (egress.error ?? egress.status).slice(0, 300) }),
      },
    });
  }
}
// Adds the time of every open connection to its total and marks it closed
export async function closeOpenIntervals(db: Db, sessionId: string, at: Date) {
  const open = await db.liveAttendance.findMany({ where: { sessionId, openedAt: { not: null } } });
  for (const row of open) {
    const seconds = row.openedAt
      ? Math.max(0, Math.floor((at.getTime() - row.openedAt.getTime()) / 1000))
      : 0;
    await db.liveAttendance.update({
      where: { id: row.id },
      data: { totalSeconds: { increment: seconds }, openedAt: null, lastLeftAt: at },
    });
  }
}

/** Applies one verified LiveKit webhook. Safe to run twice for the same event. */
export async function applyLiveWebhook(prisma: PrismaClient, event: LiveWebhook, redis?: Redis) {
  const room = parseRoomName(event.roomName);
  if (!room) return;
  const at = new Date(event.at);

  await withTenant(prisma, room.orgId, async (db) => {
    const session = await db.liveSession.findUnique({ where: { id: room.sessionId } });
    if (!session) return;

    if (event.egress) {
      await applyEgress(db, redis, session, event.egress, at);
      return;
    }

    switch (event.event) {
      case 'room_started':
        if (session.status === 'SCHEDULED' || session.status === 'LIVE') {
          await db.liveSession.update({
            where: { id: session.id },
            data: { status: 'LIVE', startedAt: session.startedAt ?? at },
          });
        }
        break;

      case 'room_finished':
        await closeOpenIntervals(db, session.id, at);
        if (session.status !== 'CANCELLED' && session.status !== 'ENDED') {
          await db.liveSession.update({
            where: { id: session.id },
            data: { status: 'ENDED', endedAt: at },
          });
        }
        break;

      case 'participant_joined': {
        if (!event.identity || !UUID_RE.test(event.identity)) break;
        const existing = await db.liveAttendance.findUnique({
          where: { sessionId_userId: { sessionId: session.id, userId: event.identity } },
        });
        if (!existing) {
          await db.liveAttendance.create({
            data: {
              orgId: room.orgId,
              sessionId: session.id,
              userId: event.identity,
              firstJoinedAt: at,
              openedAt: at,
              joinCount: 1,
            },
          });
        } else {
          await db.liveAttendance.update({
            where: { id: existing.id },
            data: { joinCount: { increment: 1 }, openedAt: existing.openedAt ?? at },
          });
        }
        break;
      }

      case 'participant_left': {
        if (!event.identity || !UUID_RE.test(event.identity)) break;
        const row = await db.liveAttendance.findUnique({
          where: { sessionId_userId: { sessionId: session.id, userId: event.identity } },
        });
        if (row?.openedAt) {
          await db.liveAttendance.update({
            where: { id: row.id },
            data: {
              totalSeconds: {
                increment: Math.max(0, Math.floor((at.getTime() - row.openedAt.getTime()) / 1000)),
              },
              openedAt: null,
              lastLeftAt: at,
            },
          });
        }
        break;
      }
    }
  });
}
