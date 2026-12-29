import { type FastifyInstance } from 'fastify';
import type { LiveSession, PrismaClient } from '../../generated/prisma/client.js';
import type { LiveKitService } from '../../infra/livekit/livekit.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../shared/errors/app-error.js';
import { requireCourseStaff, type Ctx } from '../certificates/certificates.core.js';
import { recordEvent } from '../events/events.js';
import { closeOpenIntervals } from './live.attendance.js';
import { roomName } from './live.rooms.js';

const MIN = 60_000;
const TOKEN_SECONDS = 15 * 60;
const STAFF_EARLY_MIN = 60;
const LEARNER_EARLY_MIN = 15;
const GRACE_MIN = 30;
const ATTENDED_SECONDS = 300; // five minutes in the room counts as attending

type WithCourse = LiveSession & { course: { title: string } };
const withCourse = { course: { select: { title: true } } } as const;

const view = (s: WithCourse) => ({
  id: s.id,
  courseId: s.courseId,
  courseTitle: s.course.title,
  hostId: s.hostId,
  title: s.title,
  description: s.description,
  startsAt: s.startsAt.toISOString(),
  endsAt: s.endsAt.toISOString(),
  mode: s.mode,
  chatEnabled: s.chatEnabled,
  maxParticipants: s.maxParticipants,
  status: s.status,
  startedAt: s.startedAt?.toISOString() ?? null,
  endedAt: s.endedAt?.toISOString() ?? null,
});

type Input = {
  title: string;
  description?: string;
  startsAt: Date;
  durationMinutes: number;
  mode: 'LECTURE' | 'DISCUSSION' | 'BROADCAST';
  maxParticipants: number;
};

export function createLiveService(deps: {
  prisma: PrismaClient;
  livekit: LiveKitService;
  redis: FastifyInstance['redis'];
}) {
  const { prisma, livekit, redis } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function isStaff(db: Db, ctx: Ctx, courseId: string) {
    if (roleRank[ctx.role] >= roleRank.ADMIN) return true;
    const teaches = await db.courseInstructor.findFirst({
      where: { courseId, userId: ctx.userId },
      select: { userId: true },
    });
    return Boolean(teaches);
  }

  async function isEnrolled(db: Db, ctx: Ctx, courseId: string) {
    const row = await db.enrollment.findFirst({
      where: { courseId, userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
      select: { id: true },
    });
    return Boolean(row);
  }

  async function load(db: Db, sessionId: string) {
    const session = await db.liveSession.findUnique({
      where: { id: sessionId },
      include: withCourse,
    });
    if (!session) throw new NotFoundError('Live session not found');
    return session;
  }

  // Staff and enrolled learners can see a session; everyone else gets a 404
  async function loadVisible(db: Db, ctx: Ctx, sessionId: string) {
    const session = await load(db, sessionId);
    const staff = await isStaff(db, ctx, session.courseId);
    if (!staff && !(await isEnrolled(db, ctx, session.courseId)))
      throw new NotFoundError('Live session not found');
    return { session, staff };
  }

  return {
    create(ctx: Ctx, courseId: string, input: Input) {
      return run(ctx, async (db) => {
        await requireCourseStaff(db, ctx, courseId);
        if (input.startsAt.getTime() < Date.now() - 5 * MIN) {
          throw new BadRequestError('A session cannot start in the past');
        }
        const created = await db.liveSession.create({
          data: {
            orgId: ctx.orgId,
            courseId,
            hostId: ctx.userId,
            title: input.title,
            description: input.description ?? null,
            startsAt: input.startsAt,
            endsAt: new Date(input.startsAt.getTime() + input.durationMinutes * MIN),
            mode: input.mode,
            maxParticipants: input.maxParticipants,
          },
          include: withCourse,
        });
        return view(created);
      });
    },

    update(ctx: Ctx, sessionId: string, input: Partial<Input>) {
      return run(ctx, async (db) => {
        const session = await load(db, sessionId);
        await requireCourseStaff(db, ctx, session.courseId);
        if (session.status !== 'SCHEDULED')
          throw new ConflictError('Only scheduled sessions can be changed');

        const startsAt = input.startsAt ?? session.startsAt;
        const duration =
          input.durationMinutes ??
          Math.round((session.endsAt.getTime() - session.startsAt.getTime()) / MIN);
        if (input.startsAt && input.startsAt.getTime() < Date.now() - 5 * MIN) {
          throw new BadRequestError('A session cannot start in the past');
        }
        const moved = input.startsAt && input.startsAt.getTime() !== session.startsAt.getTime();

        const updated = await db.liveSession.update({
          where: { id: sessionId },
          data: {
            ...(input.title !== undefined && { title: input.title }),
            ...(input.description !== undefined && { description: input.description }),
            ...(input.mode !== undefined && { mode: input.mode }),
            ...(input.maxParticipants !== undefined && { maxParticipants: input.maxParticipants }),
            startsAt,
            endsAt: new Date(startsAt.getTime() + duration * MIN),
            ...(moved && { reminderSentAt: null }), // remind again for the new time
          },
          include: withCourse,
        });
        return view(updated);
      });
    },

    cancel(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const session = await load(db, sessionId);
        await requireCourseStaff(db, ctx, session.courseId);
        if (session.status !== 'SCHEDULED')
          throw new ConflictError('Only scheduled sessions can be cancelled');
        const cancelled = await db.liveSession.update({
          where: { id: sessionId },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
          include: withCourse,
        });
        await recordEvent(db, 'live.cancelled', {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          payload: { sessionId },
        });
        return view(cancelled);
      });
    },

    get(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => view((await loadVisible(db, ctx, sessionId)).session));
    },

    listForCourse(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        if (!(await isStaff(db, ctx, courseId)) && !(await isEnrolled(db, ctx, courseId))) {
          throw new NotFoundError('Course not found');
        }
        const rows = await db.liveSession.findMany({
          where: { courseId },
          orderBy: { startsAt: 'asc' },
          take: 200,
          include: withCourse,
        });
        return rows.map(view);
      });
    },

    // Sessions across every course the caller teaches or is enrolled in (everything for admins)
    listMine(ctx: Ctx, range: { from?: Date; to?: Date }) {
      return run(ctx, async (db) => {
        const from = range.from ?? new Date(Date.now() - 24 * 60 * MIN);
        const to = range.to ?? new Date(Date.now() + 60 * 24 * 60 * MIN);

        let courseFilter = {};
        if (roleRank[ctx.role] < roleRank.ADMIN) {
          const taught = await db.courseInstructor.findMany({
            where: { userId: ctx.userId },
            select: { courseId: true },
          });
          const enrolled = await db.enrollment.findMany({
            where: { userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
            select: { courseId: true },
          });
          courseFilter = {
            courseId: { in: [...new Set([...taught, ...enrolled].map((c) => c.courseId))] },
          };
        }
        const rows = await db.liveSession.findMany({
          where: { ...courseFilter, startsAt: { gte: from, lte: to } },
          orderBy: { startsAt: 'asc' },
          take: 200,
          include: withCourse,
        });
        return rows.map(view);
      });
    },

    async join(ctx: Ctx, sessionId: string) {
      if (!livekit.enabled)
        await livekit.ensureRoom('', { maxParticipants: 1, emptyTimeoutSeconds: 1 }); // throws 503

      const { session, staff, name } = await run(ctx, async (db) => {
        const found = await loadVisible(db, ctx, sessionId);
        const user = await db.user.findUnique({
          where: { id: ctx.userId },
          select: { name: true },
        });
        return { ...found, name: user?.name ?? 'Participant' };
      });

      if (session.status === 'CANCELLED') throw new ConflictError('This session was cancelled');
      if (session.status === 'ENDED') throw new ConflictError('This session has ended');
      const now = Date.now();
      const opensAt =
        session.startsAt.getTime() - (staff ? STAFF_EARLY_MIN : LEARNER_EARLY_MIN) * MIN;
      if (now < opensAt) {
        throw new ConflictError(
          `The room opens ${staff ? STAFF_EARLY_MIN : LEARNER_EARLY_MIN} minutes before the start`,
        );
      }
      if (now > session.endsAt.getTime() + GRACE_MIN * MIN)
        throw new ConflictError('This session has ended');

      if ((await redis.sismember(`live:banned:${session.id}`, ctx.userId)) === 1) {
        throw new ForbiddenError('You were removed from this session');
      }
      const promoted = (await redis.sismember(`live:speakers:${session.id}`, ctx.userId)) === 1;

      if (!staff && session.mode === 'BROADCAST' && !promoted) {
        throw new ConflictError('This session is a broadcast. Watch the stream instead.');
      }

      const room = roomName(ctx.orgId, session.id);
      await livekit.ensureRoom(room, {
        maxParticipants: session.maxParticipants,
        emptyTimeoutSeconds: 10 * 60,
      });

      const canPublish = staff || session.mode === 'DISCUSSION' || promoted;
      const token = await livekit.createToken({
        roomName: room,
        identity: ctx.userId,
        name,
        canPublish,
        canPublishData: staff || session.chatEnabled,
        admin: staff,
        ttlSeconds: TOKEN_SECONDS,
        metadata: JSON.stringify({ role: staff ? 'host' : 'participant' }),
      });

      return {
        url: livekit.url,
        token,
        roomName: room,
        role: staff ? ('host' as const) : ('participant' as const),
        canPublish,
        expiresInSeconds: TOKEN_SECONDS,
      };
    },

    end(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const session = await load(db, sessionId);
        await requireCourseStaff(db, ctx, session.courseId);
        if (session.status !== 'LIVE' && session.status !== 'SCHEDULED') {
          throw new ConflictError('This session is not running');
        }
        try {
          await livekit.deleteRoom(roomName(ctx.orgId, sessionId)); // disconnects everyone
        } catch {
          // No room exists (nobody joined). Fall through and mark the session ended.
        }
        const now = new Date();
        await closeOpenIntervals(db, sessionId, now);
        const ended = await db.liveSession.update({
          where: { id: sessionId },
          data: { status: 'ENDED', endedAt: now },
          include: withCourse,
        });
        return view(ended);
      });
    },

    attendance(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const session = await load(db, sessionId);
        await requireCourseStaff(db, ctx, session.courseId);

        const learners = await db.enrollment.findMany({
          where: { courseId: session.courseId, status: { in: ['ACTIVE', 'COMPLETED'] } },
          orderBy: { id: 'asc' },
          take: 2000,
          include: {
            membership: { include: { user: { select: { id: true, name: true, email: true } } } },
          },
        });
        const rows = await db.liveAttendance.findMany({ where: { sessionId } });
        const byUser = new Map(rows.map((r) => [r.userId, r]));
        const planned = Math.max(1, (session.endsAt.getTime() - session.startsAt.getTime()) / 1000);

        const items = learners.map((l) => {
          const row = byUser.get(l.userId);
          // A learner still connected counts up to now
          const live =
            row?.openedAt && session.status === 'LIVE'
              ? Math.floor((Date.now() - row.openedAt.getTime()) / 1000)
              : 0;
          const seconds = (row?.totalSeconds ?? 0) + live;
          const attendedSeconds = session.mode === 'BROADCAST' ? 120 : ATTENDED_SECONDS;

          return {
            userId: l.userId,
            name: l.membership.user.name,
            email: l.membership.user.email,
            attended: (row?.joinCount ?? 0) > 0 && seconds >= attendedSeconds,
            minutes: Math.round(seconds / 60),
            attendancePercent: Math.min(100, Math.round((seconds * 100) / planned)),
            joinCount: row?.joinCount ?? 0,
            firstJoinedAt: row?.firstJoinedAt.toISOString() ?? null,
            lastLeftAt: row?.lastLeftAt?.toISOString() ?? null,
          };
        });
        const attended = items.filter((i) => i.attended).length;
        return {
          summary: {
            invited: items.length,
            attended,
            attendanceRate:
              items.length > 0 ? Math.round((attended * 1000) / items.length) / 10 : 0,
          },
          learners: items,
        };
      });
    },
  };
}
