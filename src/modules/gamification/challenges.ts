import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db/tenant.js';
import { localDay, shiftDay } from '../learning/learning.days.js';

type Metric = 'todayLessons' | 'weekLessons' | 'weekQuizzes';

export const CHALLENGES: {
  id: string;
  period: 'daily' | 'weekly';
  title: string;
  metric: Metric;
  target: number;
  xp: number;
}[] = [
  {
    id: 'daily-lesson',
    period: 'daily',
    title: 'Complete a lesson today',
    metric: 'todayLessons',
    target: 1,
    xp: 10,
  },
  {
    id: 'weekly-lessons',
    period: 'weekly',
    title: 'Complete 5 lessons this week',
    metric: 'weekLessons',
    target: 5,
    xp: 50,
  },
  {
    id: 'weekly-quiz',
    period: 'weekly',
    title: 'Pass a quiz this week',
    metric: 'weekQuizzes',
    target: 1,
    xp: 30,
  },
];

// Monday of the week containing this day
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return shiftDay(day, -((weekday + 6) % 7));
}

export async function challengeProgress(db: Db, userId: string, timezone: string) {
  const today = localDay(timezone);
  const monday = weekStart(today);

  const [row] = await db.$queryRaw<
    { today_lessons: number; week_lessons: number; week_quizzes: number }[]
  >(Prisma.sql`
    SELECT
      count(*) FILTER (WHERE reason = 'lesson.completed' AND d = ${today}::date)::int AS today_lessons,
      count(*) FILTER (WHERE reason = 'lesson.completed' AND d >= ${monday}::date)::int AS week_lessons,
      count(*) FILTER (WHERE reason = 'quiz.passed' AND d >= ${monday}::date)::int AS week_quizzes
    FROM (
      SELECT reason, ((created_at AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}::text)::date AS d
      FROM xp_entries
      WHERE user_id = ${userId}::uuid AND created_at >= (now() AT TIME ZONE 'UTC') - interval '8 days'
    ) x`);

  const values: Record<Metric, number> = {
    todayLessons: row?.today_lessons ?? 0,
    weekLessons: row?.week_lessons ?? 0,
    weekQuizzes: row?.week_quizzes ?? 0,
  };

  return CHALLENGES.map((c) => ({
    id: c.id,
    period: c.period,
    title: c.title,
    xp: c.xp,
    target: c.target,
    progress: Math.min(c.target, values[c.metric]),
    completed: values[c.metric] >= c.target,
    periodKey: c.period === 'daily' ? today : monday,
  }));
}
