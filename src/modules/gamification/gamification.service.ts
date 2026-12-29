import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import type { Ctx } from '../certificates/certificates.core.js';
import { resolveSettings, type SettingsOverrides } from '../settings/settings.registry.js';
import { BADGES } from './badges.js';
import { challengeProgress } from './challenges.js';
import { levelProgress } from './levels.js';

export type Period = 'week' | 'month' | 'all';
export type Scope = 'org' | 'course' | 'group';

async function orgSettings(db: Db, orgId: string) {
  const org = await db.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  return resolveSettings((org?.settings ?? {}) as SettingsOverrides);
}

async function requireEnabled(db: Db, orgId: string) {
  const settings = await orgSettings(db, orgId);
  if (!settings?.gamification?.enabled) throw new NotFoundError('Not found');
  return settings;
}

async function currentStreak(db: Db, userId: string) {
  const [row] = await db.$queryRaw<{ len: number }[]>`
    WITH d AS (
      SELECT day, day - (row_number() OVER (ORDER BY day))::int AS grp
      FROM learning_days WHERE user_id = ${userId}::uuid AND active_seconds > 0
    ), runs AS (SELECT max(day) AS end_day, count(*)::int AS len FROM d GROUP BY grp)
    SELECT len FROM runs WHERE end_day >= CURRENT_DATE - 1 ORDER BY end_day DESC LIMIT 1`;
  return row?.len ?? 0;
}

const sinceFor = (period: Period) =>
  period === 'week'
    ? new Date(Date.now() - 7 * 86_400_000)
    : period === 'month'
      ? new Date(Date.now() - 30 * 86_400_000)
      : new Date(0);

export function createGamificationService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  return {
    me(ctx: Ctx) {
      return run(ctx, async (db) => {
        const settings = await requireEnabled(db, ctx.orgId);
        const total = await db.xpEntry.aggregate({
          where: { userId: ctx.userId },
          _sum: { points: true },
        });
        const earned = await db.userBadge.findMany({
          where: { userId: ctx.userId },
          orderBy: { awardedAt: 'desc' },
        });
        const profile = await db.gamificationProfile.findUnique({
          where: { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } },
        });
        const earnedAt = new Map(earned.map((b) => [b.badgeId, b.awardedAt.toISOString()]));
        return {
          ...levelProgress(total._sum.points ?? 0),
          streakDays: await currentStreak(db, ctx.userId),
          showOnLeaderboards: profile?.showOnLeaderboards ?? true,
          leaderboardsEnabled: settings.gamification?.leaderboards ?? false,
          badges: BADGES.map((b) => ({
            id: b.id,
            name: b.name,
            description: b.description,
            earnedAt: earnedAt.get(b.id) ?? null,
          })),
          challenges: (
            await challengeProgress(db, ctx.userId, settings?.locale?.timezone as string)
          ).map(({ periodKey: _periodKey, ...rest }) => rest),
        };
      });
    },

    setPrivacy(ctx: Ctx, showOnLeaderboards: boolean) {
      return run(ctx, async (db) => {
        await requireEnabled(db, ctx.orgId);
        await db.gamificationProfile.upsert({
          where: { orgId_userId: { orgId: ctx.orgId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, userId: ctx.userId, showOnLeaderboards },
          update: { showOnLeaderboards },
        });
        return { showOnLeaderboards };
      });
    },

    leaderboard(ctx: Ctx, q: { scope: Scope; id?: string; period: Period; limit: number }) {
      return run(ctx, async (db) => {
        const settings = await requireEnabled(db, ctx.orgId);
        if (!settings?.gamification?.leaderboards) throw new NotFoundError('Not found');

        let scopeFilter = Prisma.empty;
        if (q.scope === 'course') {
          if (!q.id) throw new NotFoundError('Course not found');
          const enrolled = await db.enrollment.findFirst({
            where: { courseId: q.id, userId: ctx.userId },
            select: { id: true },
          });
          if (!enrolled && roleRank[ctx.role] < roleRank.INSTRUCTOR)
            throw new ForbiddenError('Join the course to see its leaderboard');
          scopeFilter = Prisma.sql`AND x.course_id = ${q.id}::uuid`;
        } else if (q.scope === 'group') {
          if (!q.id) throw new NotFoundError('Group not found');
          const member = await db.groupMember.findFirst({
            where: { groupId: q.id, userId: ctx.userId },
            select: { userId: true },
          });
          if (!member && roleRank[ctx.role] < roleRank.ADMIN)
            throw new ForbiddenError('Only group members can see this leaderboard');
          scopeFilter = Prisma.sql`AND x.user_id IN (SELECT user_id FROM group_members WHERE group_id = ${q.id}::uuid)`;
        }

        const ranked = await db.$queryRaw<
          { user_id: string; xp: number; rank: number }[]
        >(Prisma.sql`
          WITH totals AS (
            SELECT x.user_id, sum(x.points)::int AS xp
            FROM xp_entries x
            LEFT JOIN gamification_profiles p ON p.org_id = x.org_id AND p.user_id = x.user_id
            WHERE x.created_at >= ${sinceFor(q.period)}
              AND coalesce(p.show_on_leaderboards, true)
              ${scopeFilter}
            GROUP BY x.user_id
            HAVING sum(x.points) > 0
          )
          SELECT user_id, xp, rank() OVER (ORDER BY xp DESC)::int AS rank
          FROM totals ORDER BY xp DESC, user_id LIMIT ${q.limit}`);

        const users = await db.user.findMany({
          where: { id: { in: ranked.map((r) => r.user_id) } },
          select: { id: true, name: true },
        });
        const names = new Map(users.map((u) => [u.id, u.name]));
        const entries = ranked.map((r) => ({
          rank: r.rank,
          userId: r.user_id,
          name: names.get(r.user_id) ?? 'Learner',
          xp: r.xp,
          isMe: r.user_id === ctx.userId,
        }));
        return { scope: q.scope, period: q.period, entries };
      });
    },
  };
}
