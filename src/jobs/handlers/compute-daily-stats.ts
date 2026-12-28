import { Prisma } from '../../generated/prisma/client.js';
import { localDay, shiftDay } from '../../modules/learning/learning.days.js';
import {
  resolveSettings,
  type SettingsOverrides,
} from '../../modules/settings/settings.registry.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import type { JobContext } from '../context.js';

const SOURCES = {
  enrollments: { table: 'enrollments', ts: 'enrolled_at' },
  completions: { table: 'enrollments', ts: 'completed_at' },
  lessonsCompleted: { table: 'lesson_progress', ts: 'completed_at' },
  quizAttempts: { table: 'quiz_attempts', ts: 'submitted_at' },
  quizPassed: { table: 'quiz_attempts', ts: 'submitted_at', where: 'passed = true' },
  certificatesIssued: { table: 'certificates', ts: 'issued_at' },
} as const;
type Metric = keyof typeof SOURCES;
const METRICS = Object.keys(SOURCES) as Metric[];

const toDate = (day: string) => new Date(`${day}T00:00:00Z`);

// Counts per local day and per course for one metric
async function countsByDay(db: Db, metric: Metric, timezone: string, since: Date) {
  const source: { table: string; ts: string; where?: string } = SOURCES[metric];
  return db.$queryRaw<{ day: string; course_id: string; n: number }[]>(Prisma.sql`
    SELECT to_char(((${Prisma.raw(source.ts)} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}::text)::date, 'YYYY-MM-DD') AS day,
           course_id,
           count(*)::int AS n
    FROM ${Prisma.raw(source.table)}
    WHERE ${Prisma.raw(source.ts)} >= ${since}
    ${source.where ? Prisma.sql`AND ${Prisma.raw(source.where)}` : Prisma.empty}
    GROUP BY 1, 2`);
}

/**
 * Recomputes the daily numbers behind the trend charts. Idempotent:
 */
export async function computeDailyStats(
  ctx: Pick<JobContext, 'prisma' | 'log'>,
  opts: { days?: number } = {},
) {
  const orgs = await ctx.prisma.organization.findMany({ select: { id: true, settings: true } });

  for (const org of orgs) {
    const timezone = resolveSettings((org.settings ?? {}) as SettingsOverrides)?.locale
      ?.timezone as string;

    await withTenant(ctx.prisma, org.id, async (db) => {
      const seeded = await db.orgDailyStat.findFirst({ select: { day: true } });
      const days = opts.days ?? (seeded ? 3 : 90);
      const end = localDay(timezone);
      const start = shiftDay(end, -(days - 1));
      const dayList = Array.from({ length: days }, (_, i) => shiftDay(start, i));
      // One day of slack either side, because "a local day" isn't a UTC day
      const since = toDate(shiftDay(start, -1));

      const courseIds = new Set(
        (await db.course.findMany({ select: { id: true } })).map((c) => c.id),
      );
      const perCourse = new Map<string, Record<Metric, number>>(); // "courseId|day" -> counts
      const perOrg = new Map<string, Record<Metric | 'activeLearners' | 'activeSeconds', number>>();

      const empty = () => Object.fromEntries(METRICS.map((m) => [m, 0])) as Record<Metric, number>;
      const orgDay = (day: string) => {
        let row = perOrg.get(day);
        if (!row) {
          row = { ...empty(), activeLearners: 0, activeSeconds: 0 };
          perOrg.set(day, row);
        }
        return row;
      };

      for (const metric of METRICS) {
        for (const row of await countsByDay(db, metric, timezone, since)) {
          if (row.day < start || row.day > end) continue;
          orgDay(row.day)[metric] += row.n;
          if (!courseIds.has(row.course_id)) continue;
          const key = `${row.course_id}|${row.day}`;
          const entry = perCourse.get(key) ?? empty();
          entry[metric] += row.n;
          perCourse.set(key, entry);
        }
      }

      const activity = await db.$queryRaw<{ day: string; learners: number; seconds: number }[]>`
        SELECT to_char(day, 'YYYY-MM-DD') AS day,
               count(DISTINCT user_id)::int AS learners,
               coalesce(sum(active_seconds), 0)::int AS seconds
        FROM learning_days
        WHERE day >= ${start}::date AND active_seconds > 0
        GROUP BY 1`;
      for (const row of activity) {
        if (row.day > end) continue;
        const target = orgDay(row.day);
        target.activeLearners = row.learners;
        target.activeSeconds = row.seconds;
      }

      const range = { gte: toDate(start), lte: toDate(end) };
      await db.orgDailyStat.deleteMany({ where: { day: range } });
      await db.orgDailyStat.createMany({
        data: dayList.map((day) => ({
          orgId: org.id,
          day: toDate(day),
          ...(perOrg.get(day) ?? { ...empty(), activeLearners: 0, activeSeconds: 0 }),
        })),
      });

      await db.courseDailyStat.deleteMany({ where: { day: range } });
      await db.courseDailyStat.createMany({
        data: [...perCourse.entries()].map(([key, counts]) => {
          const [courseId = '', day = ''] = key.split('|');
          return { orgId: org.id, courseId, day: toDate(day), ...counts };
        }),
      });
    });
  }
  ctx.log.info({ organizations: orgs.length }, 'Computed daily stats');
}
