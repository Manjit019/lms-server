import type { FastifyInstance } from 'fastify';
import type { LivePoll, PrismaClient } from '../../generated/prisma/client.js';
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
import { roomName } from './live.rooms.js';
import { recordAudit } from '../audit/audit.js';

type Redis = FastifyInstance['redis'];

const DAY = 24 * 60 * 60;
const speakersKey = (sessionId: string) => `live:speakers:${sessionId}`;
const bannedKey = (sessionId: string) => `live:banned:${sessionId}`;

export function createLiveRoomService(deps: {
  prisma: PrismaClient;
  livekit: LiveKitService;
  redis: Redis;
}) {
  const { prisma, livekit, redis } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  // Access

  async function staffSession(db: Db, ctx: Ctx, sessionId: string) {
    const session = await db.liveSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError('Live session not found');
    await requireCourseStaff(db, ctx, session.courseId);
    return session;
  }

  // Staff and enrolled learners; everyone else gets a 404
  async function memberSession(db: Db, ctx: Ctx, sessionId: string) {
    const session = await db.liveSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundError('Live session not found');
    const teaches =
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
    if (!teaches && !enrolled) throw new NotFoundError('Live session not found');
    return { session, staff: teaches };
  }

  const requireLive = (session: { status: string }) => {
    if (session.status !== 'LIVE') throw new ConflictError('This session is not live right now');
  };

  async function inRoom(room: string, userId: string) {
    const person = (await livekit.listParticipants(room)).find((p) => p.identity === userId);
    if (!person) throw new ConflictError('That person is not in the room');
    return person;
  }

  // Instructors and administrators cannot be muted or removed
  async function assertNotStaff(db: Db, ctx: Ctx, userId: string) {
    const member = await db.membership.findUnique({
      where: { orgId_userId: { orgId: ctx.orgId, userId } },
      select: { role: true },
    });
    if (member && roleRank[member.role] >= roleRank.INSTRUCTOR) {
      throw new ForbiddenError('You cannot do this to an instructor');
    }
  }

  //Polls

  async function pollViews(db: Db, polls: LivePoll[], userId: string, staff: boolean) {
    if (polls.length === 0) return [];
    const ids = polls.map((p) => p.id);
    const counts = await db.livePollVote.groupBy({
      by: ['pollId', 'optionIndex'],
      where: { pollId: { in: ids } },
      _count: { _all: true },
    });
    const mine = await db.livePollVote.findMany({ where: { pollId: { in: ids }, userId } });

    return polls.map((p) => {
      const results = p.options.map(
        (_, index) =>
          counts.find((c) => c.pollId === p.id && c.optionIndex === index)?._count._all ?? 0,
      );
      const show = staff || p.status === 'CLOSED';
      return {
        id: p.id,
        question: p.question,
        options: p.options,
        status: p.status,
        createdAt: p.createdAt.toISOString(),
        closedAt: p.closedAt?.toISOString() ?? null,
        results: show ? results : null,
        totalVotes: show ? results.reduce((sum, n) => sum + n, 0) : null,
        myVote: mine.find((v) => v.pollId === p.id)?.optionIndex ?? null,
      };
    });
  }

  return {
    // Participants

    participants(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        const people = await livekit.listParticipants(roomName(ctx.orgId, sessionId));
        return people
          .sort(
            (a, b) =>
              (a.handRaisedAt ?? Infinity) - (b.handRaisedAt ?? Infinity) ||
              a.name.localeCompare(b.name),
          )
          .map((p) => ({
            userId: p.identity,
            name: p.name,
            joinedAt: new Date(p.joinedAt).toISOString(),
            handRaisedAt: p.handRaisedAt ? new Date(p.handRaisedAt).toISOString() : null,
            canSpeak: p.canPublish,
            chatAllowed: p.canPublishData,
            mediaMuted: p.tracks.length > 0 && p.tracks.every((t) => t.muted),
          }));
      });
    },

    //Hand raise

    raiseHand(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const { session } = await memberSession(db, ctx, sessionId);
        requireLive(session);
        const room = roomName(ctx.orgId, sessionId);
        const me = await inRoom(room, ctx.userId);
        if (me.canPublish) throw new ConflictError('You can already speak');
        const raisedAt = me.handRaisedAt ?? Date.now(); // raising twice keeps your place in the queue
        await livekit.setParticipant(room, ctx.userId, { handRaisedAt: raisedAt });
        return { raisedAt: new Date(raisedAt).toISOString() };
      });
    },

    lowerHand(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const { session } = await memberSession(db, ctx, sessionId);
        requireLive(session);
        const room = roomName(ctx.orgId, sessionId);
        await inRoom(room, ctx.userId);
        await livekit.setParticipant(room, ctx.userId, { handRaisedAt: null });
        return { raisedAt: null };
      });
    },

    // Speakers and moderation

    promote(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        requireLive(session);
        const room = roomName(ctx.orgId, sessionId);
        await inRoom(room, userId);
        await livekit.setParticipant(room, userId, { canPublish: true, handRaisedAt: null });
        await redis.sadd(speakersKey(sessionId), userId);
        await redis.expire(speakersKey(sessionId), DAY);
        await livekit.sendData(room, 'speaker', { type: 'promoted' }, [userId]);
        return { ok: true as const };
      });
    },

    demote(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        requireLive(session);
        await assertNotStaff(db, ctx, userId);
        const room = roomName(ctx.orgId, sessionId);
        await redis.srem(speakersKey(sessionId), userId);
        // In discussion mode everyone may speak, so only lecture-mode speakers are demoted
        if (session.mode !== 'DISCUSSION') {
          await inRoom(room, userId);
          await livekit.setParticipant(room, userId, { canPublish: false });
          await livekit.sendData(room, 'speaker', { type: 'demoted' }, [userId]);
        }
        return { ok: true as const };
      });
    },

    mute(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        requireLive(session);
        await assertNotStaff(db, ctx, userId);
        const room = roomName(ctx.orgId, sessionId);
        await inRoom(room, userId);
        return { muted: await livekit.muteParticipant(room, userId) };
      });
    },

    remove(ctx: Ctx, sessionId: string, userId: string, ban: boolean) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        requireLive(session);
        await assertNotStaff(db, ctx, userId);
        if (ban) {
          await redis.sadd(bannedKey(sessionId), userId);
          await redis.expire(bannedKey(sessionId), DAY);
        }
        try {
          await livekit.removeParticipant(roomName(ctx.orgId, sessionId), userId);
        } catch {
          // Already gone: the ban still applies
        }
        await recordAudit(db, {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          action: 'live.participant_removed',
          targetType: 'user',
          targetId: userId,
          metadata: { ban },
        });
        return { ok: true as const };
      });
    },

    unban(ctx: Ctx, sessionId: string, userId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        await redis.srem(bannedKey(sessionId), userId);
        return { ok: true as const };
      });
    },

    // Chat lock

    setChat(ctx: Ctx, sessionId: string, enabled: boolean) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        if (session.status === 'ENDED' || session.status === 'CANCELLED') {
          throw new ConflictError('This session is over');
        }
        await db.liveSession.update({ where: { id: sessionId }, data: { chatEnabled: enabled } });

        if (session.status === 'LIVE') {
          const room = roomName(ctx.orgId, sessionId);
          const people = await livekit.listParticipants(room);
          const staff = await db.membership.findMany({
            where: {
              userId: { in: people.map((p) => p.identity) },
              role: { in: ['INSTRUCTOR', 'ADMIN', 'OWNER'] },
            },
            select: { userId: true },
          });
          const staffIds = new Set(staff.map((s) => s.userId));
          const learners = people.filter((p) => !staffIds.has(p.identity));
          for (let i = 0; i < learners.length; i += 20) {
            await Promise.all(
              learners
                .slice(i, i + 20)
                .map((p) => livekit.setParticipant(room, p.identity, { canPublishData: enabled })),
            );
          }
          await livekit.sendData(room, 'chat-state', { enabled });
        }
        return { chatEnabled: enabled };
      });
    },

    // Polls

    createPoll(ctx: Ctx, sessionId: string, input: { question: string; options: string[] }) {
      return run(ctx, async (db) => {
        const session = await staffSession(db, ctx, sessionId);
        requireLive(session);
        if (
          await db.livePoll.findFirst({
            where: { sessionId, status: 'OPEN' },
            select: { id: true },
          })
        ) {
          throw new ConflictError('Close the open poll before starting another');
        }
        const poll = await db.livePoll.create({
          data: {
            orgId: ctx.orgId,
            sessionId,
            createdById: ctx.userId,
            question: input.question,
            options: input.options,
          },
        });
        await livekit.sendData(roomName(ctx.orgId, sessionId), 'poll', {
          type: 'opened',
          poll: { id: poll.id, question: poll.question, options: poll.options },
        });
        return (await pollViews(db, [poll], ctx.userId, true))[0]!;
      });
    },

    listPolls(ctx: Ctx, sessionId: string) {
      return run(ctx, async (db) => {
        const { staff } = await memberSession(db, ctx, sessionId);
        const polls = await db.livePoll.findMany({
          where: { sessionId },
          orderBy: { id: 'desc' },
          take: 50,
        });
        return pollViews(db, polls, ctx.userId, staff);
      });
    },

    vote(ctx: Ctx, sessionId: string, pollId: string, optionIndex: number) {
      return run(ctx, async (db) => {
        const { session, staff } = await memberSession(db, ctx, sessionId);
        if (staff) throw new ForbiddenError('Instructors cannot vote');
        requireLive(session);
        const poll = await db.livePoll.findFirst({ where: { id: pollId, sessionId } });
        if (!poll) throw new NotFoundError('Poll not found');
        if (poll.status !== 'OPEN') throw new ConflictError('This poll is closed');
        if (optionIndex >= poll.options.length)
          throw new BadRequestError('That option does not exist');

        await db.livePollVote.upsert({
          where: { pollId_userId: { pollId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, pollId, userId: ctx.userId, optionIndex },
          update: { optionIndex },
        });
        return (await pollViews(db, [poll], ctx.userId, false))[0];
      });
    },

    closePoll(ctx: Ctx, sessionId: string, pollId: string) {
      return run(ctx, async (db) => {
        await staffSession(db, ctx, sessionId);
        const poll = await db.livePoll.findFirst({ where: { id: pollId, sessionId } });
        if (!poll) throw new NotFoundError('Poll not found');
        if (poll.status !== 'OPEN') throw new ConflictError('This poll is already closed');
        const closed = await db.livePoll.update({
          where: { id: pollId },
          data: { status: 'CLOSED', closedAt: new Date() },
        });
        const [view] = await pollViews(db, [closed], ctx.userId, true);
        await livekit.sendData(roomName(ctx.orgId, sessionId), 'poll', {
          type: 'closed',
          pollId,
          results: view?.results,
          totalVotes: view?.totalVotes,
        });
        return view;
      });
    },
  };
}
