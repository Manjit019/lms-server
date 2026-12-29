import { randomUUID } from 'node:crypto';
import type { LiveRecording, PrismaClient } from '../../generated/prisma/client.js';
import type { LiveKitService } from '../../infra/livekit/livekit.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import { requireCourseStaff, type Ctx } from '../certificates/certificates.core.js';
import { resolveSettings, type SettingsOverrides } from '../settings/settings.registry.js';
import { roomName } from './live.rooms.js';
import { recordAudit } from '../audit/audit.js';

const PLAYBACK_SECONDS = 60 * 60;
const ACTIVE = ['STARTING', 'RECORDING', 'PROCESSING'] as const;
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'recording';

type Row = LiveRecording & { session: { title: string } };
const withSession = { session: { select: { title: true } } } as const;

const view = (r: Row, staff: boolean) => ({
  id: r.id,
  sessionId: r.sessionId,
  sessionTitle: r.session.title,
  status: r.status,
  published: r.published,
  lessonId: r.lessonId,
  durationSeconds: r.durationSeconds,
  sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes),
  startedAt: r.startedAt.toISOString(),
  endedAt: r.endedAt?.toISOString() ?? null,
  error: staff ? r.error : null,
});

export function createRecordingService(deps: {
  prisma: PrismaClient;
  livekit: LiveKitService;
  storage: StorageService;
}) {
  const { prisma, livekit, storage } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function staffSession(db: Db, ctx: Ctx, sessionId: string) {
    const session = await db.liveSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError('Live session not found');
    await requireCourseStaff(db, ctx, session.courseId);
    return session;
  }

  // Staff, or a learner enrolled in the session's course. Everyone else gets a 404.
  async function memberSession(db: Db, ctx: Ctx, sessionId: string) {
    const session = await db.liveSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError('Live session not found');
    const staff =
      roleRank[ctx.role] >= roleRank.ADMIN ||
      Boolean(
        await db.courseInstructor.findFirst({
          where: { courseId: session.courseId, userId: ctx.userId },
        }),
      );
    const enrolled = await db.enrollment.findFirst({
      where: {
        courseId: session.courseId,
        userId: ctx.userId,
        status: { in: ['ACTIVE', 'COMPLETED'] },
      },
      select: { id: true },
    });
    if (!staff && !enrolled) throw new NotFoundError('Live session not found');
    return { session, staff };
  }

  async function loadRecording(db: Db, sessionId: string, recordingId: string) {
    const recording = await db.liveRecording.findFirst({
      where: { id: recordingId, sessionId },
      include: withSession,
    });
    if (!recording) throw new NotFoundError('Recording not found');
    return recording;
  }

  return {
    start(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        if (session.status !== 'LIVE')
          throw new ConflictError('This session is not live right now');

        const org = await db.organization.findUnique({
          where: { id: ctx.orgId },
          select: { settings: true },
        });
        if (!resolveSettings((org?.settings ?? {}) as SettingsOverrides)?.live?.recordingEnabled) {
          throw new ForbiddenError('Recording is turned off for this organization');
        }
        if (!livekit.recording) {
          throw new AppError(
            503,
            'RECORDING_UNAVAILABLE',
            'Recording is not configured on this server',
          );
        }
        if (
          await db.liveRecording.findFirst({
            where: { sessionId, status: { in: ['STARTING', 'RECORDING'] } },
          })
        ) {
          throw new ConflictError('This session is already being recorded');
        }

        const id = randomUUID();
        const fileKey = `orgs/${ctx.orgId}/recordings/${sessionId}/${id}.mp4`;
        // The row comes first, so a failed start is visible instead of silent
        await db.liveRecording.create({
          data: {
            id,
            orgId: ctx.orgId,
            sessionId,
            startedById: ctx.userId,
            fileKey,
            egressId: `pending:${id}`,
          },
        });

        await recordAudit(db, {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          action: 'recording.started',
          targetType: 'recording',
          targetId: id,
        });

        const room = roomName(ctx.orgId, sessionId);
        try {
          const { egressId } = await livekit.startRecording(room, fileKey);
          await db.liveRecording.update({ where: { id }, data: { egressId } });
        } catch (err) {
          await db.liveRecording.update({
            where: { id },
            data: {
              status: 'FAILED',
              error: 'The recorder could not be started',
              endedAt: new Date(),
            },
          });
          if (err instanceof AppError) throw err;
          throw new AppError(503, 'RECORDING_UNAVAILABLE', 'The recorder could not be started');
        }
        await livekit.sendData(room, 'recording', { recording: true }).catch(() => undefined);
        return view(await loadRecording(db, sessionId, id), true);
      });
    },

    stop(ctx: Ctx, sessionId: string, recordingId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        const recording = await loadRecording(db, sessionId, recordingId);
        if (recording.status !== 'STARTING' && recording.status !== 'RECORDING') {
          throw new ConflictError('This recording is not running');
        }
        if (recording.egressId.startsWith('pending:'))
          throw new ConflictError('The recorder is still starting');
        await livekit.stopRecording(recording.egressId);
        await db.liveRecording.update({
          where: { id: recordingId },
          data: { status: 'PROCESSING' },
        });
        await livekit
          .sendData(roomName(ctx.orgId, sessionId), 'recording', { recording: false })
          .catch(() => undefined);
        return view(await loadRecording(db, sessionId, recordingId), true);
      });
    },

    list(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const { staff } = await memberSession(db, ctx, sessionId);
        const rows = await db.liveRecording.findMany({
          where: { sessionId, ...(!staff && { status: 'READY', published: true }) },
          orderBy: { startedAt: 'desc' },
          take: 50,
          include: withSession,
        });
        return rows.map((r) => view(r, staff));
      });
    },

    patch(
      ctx: Ctx,
      sessionId: string,
      recordingId: string,
      input: { published?: boolean; lessonId?: string | null },
    ) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        const recording = await loadRecording(db, sessionId, recordingId);
        if (input.published && recording.status !== 'READY') {
          throw new ConflictError('Only finished recordings can be published');
        }
        if (input.lessonId) {
          const lesson = await db.lesson.findFirst({
            where: { id: input.lessonId, courseId: session.courseId },
            select: { id: true },
          });
          if (!lesson) throw new BadRequestError('That lesson is not part of this course');
        }
        await db.liveRecording.update({
          where: { id: recordingId },
          data: {
            ...(input.published !== undefined && { published: input.published }),
            ...(input.lessonId !== undefined && { lessonId: input.lessonId }),
          },
        });
        return view(await loadRecording(db, sessionId, recordingId), true);
      });
    },

    async playbackUrl(ctx: Ctx, sessionId: string, recordingId: string) {
      const found = await run(ctx, async (db) => {
        const { staff } = await memberSession(db, ctx, sessionId);
        const recording = await loadRecording(db, sessionId, recordingId);
        // Learners only ever see published, finished recordings
        if (recording.status !== 'READY' || (!staff && !recording.published)) {
          throw new NotFoundError('Recording not found');
        }
        return recording;
      });
      const url = await storage.getDownloadUrl(found.fileKey, {
        fileName: `${slug(found.session.title)}.mp4`,
        contentType: 'video/mp4',
        expiresInSeconds: PLAYBACK_SECONDS,
      });
      return { url, expiresInSeconds: PLAYBACK_SECONDS };
    },

    remove(ctx: Ctx, sessionId: string, recordingId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        const recording = await loadRecording(db, sessionId, recordingId);
        if ((ACTIVE as readonly string[]).includes(recording.status)) {
          throw new ConflictError('Stop the recording before deleting it');
        }
        await db.liveRecording.delete({ where: { id: recordingId } });
        if (recording.status === 'READY') {
          await storage.delete(recording.fileKey).catch(() => undefined); // the orphan sweeper catches leftovers
        }
        await recordAudit(db, {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          action: 'recording.deleted',
          targetType: 'recording',
          targetId: recordingId,
        });

        return { ok: true as const };
      });
    },

    // Published recordings linked to a lesson, for the lesson page
    forLesson(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        const staff =
          roleRank[ctx.role] >= roleRank.ADMIN ||
          Boolean(await db.courseInstructor.findFirst({ where: { courseId, userId: ctx.userId } }));
        const enrolled = await db.enrollment.findFirst({
          where: { courseId, userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
          select: { id: true },
        });
        if (!staff && !enrolled) throw new NotFoundError('Course not found');

        const rows = await db.liveRecording.findMany({
          where: {
            lessonId,
            status: 'READY',
            ...(!staff && { published: true }),
            session: { courseId },
          },
          orderBy: { startedAt: 'desc' },
          take: 20,
          include: withSession,
        });
        return rows.map((r) => view(r, staff));
      });
    },
  };
}
