import { Prisma } from '../../generated/prisma/client.js';
import { BADGES, earnedBadgeIds, type BadgeStats } from '../../modules/gamification/badges.js';
import { challengeProgress } from '../../modules/gamification/challenges.js';
import { STREAK_MILESTONES, XP } from '../../modules/gamification/levels.js';
import { recordEvent } from '../../modules/events/events.js';
import {
  resolveSettings,
  type SettingsOverrides,
} from '../../modules/settings/settings.registry.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const HOUR_MS = 60 * 60 * 1000;

// Where each kind of XP comes from
async function insertLessonXp(db: Db, since: Date) {
  return db.$queryRaw<{ user_id: string }[]>(Prisma.sql`
    INSERT INTO xp_entries (
      id,
      org_id,
      user_id,
      points,
      reason,
      source_key,
      course_id,
      created_at
    )
    SELECT
      gen_random_uuid(),
      p.org_id,
      p.user_id,
      ${XP.lesson},
      'lesson.completed',
      'lesson:' || p.lesson_id,
      p.course_id,
      p.completed_at
    FROM lesson_progress p
    JOIN enrollments e
      ON e.org_id = p.org_id
      AND e.course_id = p.course_id
      AND e.user_id = p.user_id
      AND e.status <> 'DROPPED'
    WHERE p.completed_at >= ${since}
    ON CONFLICT (org_id, user_id, source_key) DO NOTHING
    RETURNING user_id
  `);
}

async function insertQuizXp(db: Db, since: Date) {
  const passed = await db.$queryRaw<{ user_id: string }[]>(Prisma.sql`
    INSERT INTO xp_entries (id, org_id, user_id, points, reason, source_key, course_id, created_at)
    SELECT gen_random_uuid(), a.org_id, a.user_id, ${XP.quizPassed}, 'quiz.passed', 'quiz:' || a.quiz_id, a.course_id, a.submitted_at
    FROM quiz_attempts a
    WHERE a.status = 'SUBMITTED' AND a.passed = true AND a.submitted_at >= ${since}
    ON CONFLICT (org_id, user_id, source_key) DO NOTHING
    RETURNING user_id`);
  const perfect = await db.$queryRaw<{ user_id: string }[]>(Prisma.sql`
    INSERT INTO xp_entries (id, org_id, user_id, points, reason, source_key, course_id, created_at)
    SELECT gen_random_uuid(), a.org_id, a.user_id, ${XP.quizPerfect}, 'quiz.perfect', 'quiz-perfect:' || a.quiz_id, a.course_id, a.submitted_at
    FROM quiz_attempts a
    WHERE a.status = 'SUBMITTED' AND a.score_percent = 100 AND a.submitted_at >= ${since}
    ON CONFLICT (org_id, user_id, source_key) DO NOTHING
    RETURNING user_id`);
  return [...passed, ...perfect];
}

async function insertCourseXp(db: Db, since: Date) {
  return db.$queryRaw<{ user_id: string }[]>(Prisma.sql`
    INSERT INTO xp_entries (id, org_id, user_id, points, reason, source_key, course_id, created_at)
    SELECT gen_random_uuid(), e.org_id, e.user_id, ${XP.course}, 'course.completed', 'course:' || e.course_id, e.course_id, e.completed_at
    FROM enrollments e
    WHERE e.status = 'COMPLETED' AND e.completed_at >= ${since}
    ON CONFLICT (org_id, user_id, source_key) DO NOTHING
    RETURNING user_id`);
}

// Current run of consecutive learning days (alive if it reaches today or yesterday)
async function currentStreaks(db: Db) {
  const rows = await db.$queryRaw<{ user_id: string; start_day: string; len: number }[]>`
    WITH d AS (
      SELECT user_id, day, day - (row_number() OVER (PARTITION BY user_id ORDER BY day))::int AS grp
      FROM learning_days WHERE active_seconds > 0
    ), runs AS (
      SELECT user_id, min(day) AS start_day, max(day) AS end_day, count(*)::int AS len
      FROM d GROUP BY user_id, grp
    )
    SELECT user_id, to_char(start_day, 'YYYY-MM-DD') AS start_day, len
    FROM runs WHERE end_day >= CURRENT_DATE - 1`;
  return rows;
}

/**
 * Turns learning activity into XP, badges and challenge rewards. Idempotent: every award has
 * a unique source key, so running it twice (or from two workers) never pays twice.
 */
export async function awardGamification(
  ctx: Pick<JobContext, 'prisma' | 'log'>,
  opts: { sinceHours?: number } = {},
) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true, settings: true } });

  for (const org of orgs) {
    const settings = resolveSettings((org.settings ?? {}) as SettingsOverrides);
    if (!settings?.gamification?.enabled) continue;
    const timezone = settings?.locale?.timezone as string;

    await withTenant(ctx.prisma, org.id, async (db) => {
      const seeded = await db.xpEntry.findFirst({ select: { id: true } });
      const since = opts.sinceHours
        ? new Date(Date.now() - opts.sinceHours * HOUR_MS)
        : seeded
          ? new Date(Date.now() - 2 * HOUR_MS)
          : new Date(0);

      const touched = new Set<string>();
      for (const rows of [
        await insertLessonXp(db, since),
        await insertQuizXp(db, since),
        await insertCourseXp(db, since),
      ]) {
        for (const r of rows) touched.add(r.user_id);
      }

      // Streak bonuses: once per streak and milestone
      const streaks = new Map<string, number>();
      for (const s of await currentStreaks(db)) {
        streaks.set(s.user_id, s.len);
        for (const m of STREAK_MILESTONES) {
          if (s.len < m.days) continue;
          touched.add(s.user_id);
          await db.xpEntry.createMany({
            data: [
              {
                orgId: org.id,
                userId: s.user_id,
                points: m.points,
                reason: 'streak.milestone',
                sourceKey: `streak:${m.days}:${s.start_day}`,
              },
            ],
            skipDuplicates: true,
          });
        }
      }

      const users = [...touched];
      if (users.length === 0) return;

      // Challenges
      for (const userId of users) {
        for (const c of await challengeProgress(db, userId, timezone)) {
          if (!c.completed) continue;
          await db.xpEntry.createMany({
            data: [
              {
                orgId: org.id,
                userId,
                points: c.xp,
                reason: 'challenge.completed',
                sourceKey: `challenge:${c.id}:${c.periodKey}`,
              },
            ],
            skipDuplicates: true,
          });
        }
      }

      // Badges
      const counts = await db.xpEntry.groupBy({
        by: ['userId', 'reason'],
        where: {
          userId: { in: users },
          reason: { in: ['lesson.completed', 'quiz.passed', 'quiz.perfect', 'course.completed'] },
        },
        _count: { _all: true },
      });
      for (const userId of users) {
        const n = (reason: string) =>
          counts.find((c) => c.userId === userId && c.reason === reason)?._count._all ?? 0;
        const stats: BadgeStats = {
          lessons: n('lesson.completed'),
          quizzesPassed: n('quiz.passed'),
          perfectQuizzes: n('quiz.perfect'),
          courses: n('course.completed'),
          streak: streaks.get(userId) ?? 0,
        };
        for (const badgeId of earnedBadgeIds(stats)) {
          const created = await db.userBadge.createMany({
            data: [{ orgId: org.id, userId, badgeId }],
            skipDuplicates: true,
          });
          if (created.count === 1) {
            await recordEvent(db, 'badge.earned', {
              orgId: org.id,
              actorId: userId,
              payload: { userId, badgeId },
            });
          }
        }
      }
    });
  }
  ctx.log.info({ badges: BADGES.length }, 'Gamification sweep finished');
}
