import type { PrismaClient } from '../../generated/prisma/client.js';
import type { LiveWebhook } from '../../infra/livekit/livekit.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { parseRoomName, UUID_RE } from './live.rooms.js';

type EgressUpdate = NonNullable<LiveWebhook['egress']>;

const FINAL = new Set(['READY', 'FAILED']);

// Moves a recording forward, never backwards, as LiveKit reports on the egress job
async function applyEgress(db: Db, egress: EgressUpdate, at: Date) {
  const recording = await db.liveRecording.findUnique({ where: { egressId: egress.id } });
  if (!recording || FINAL.has(recording.status)) return;

  switch (egress.status) {
    case 'ACTIVE':
      if (recording.status === 'STARTING') {
        await db.liveRecording.update({
          where: { id: recording.id },
          data: { status: 'RECORDING' },
        });
      }
      break;
    case 'ENDING':
      await db.liveRecording.update({
        where: { id: recording.id },
        data: { status: 'PROCESSING' },
      });
      break;
    case 'COMPLETE':
      await db.liveRecording.update({
        where: { id: recording.id },
        data: {
          status: 'READY',
          endedAt: at,
          durationSeconds: egress.durationSeconds,
          sizeBytes: egress.sizeBytes === null ? null : BigInt(egress.sizeBytes),
        },
      });
      break;
    case 'FAILED':
    case 'ABORTED':
    case 'LIMIT_REACHED':
      await db.liveRecording.update({
        where: { id: recording.id },
        data: {
          status: 'FAILED',
          endedAt: at,
          error: (egress.error ?? egress.status).slice(0, 300),
        },
      });
      break;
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
export async function applyLiveWebhook(prisma: PrismaClient, event: LiveWebhook) {
  const room = parseRoomName(event.roomName);
  if (!room) return;
  const at = new Date(event.at);

  await withTenant(prisma, room.orgId, async (db) => {
    const session = await db.liveSession.findUnique({ where: { id: room.sessionId } });
    if (!session) return;

    if (event.egress) {
      await applyEgress(db, event.egress, at);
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
