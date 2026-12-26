import type { Db } from '../../shared/db/tenant.js';
import { localDay, weekStart } from './learning.days.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// Minutes of tracked learning and lessons completed today and since Monday,
// in the learner's own time zone
export async function weeklyProgress(db: Db, userId: string, timezone: string) {
  const today = localDay(timezone);
  const startOfWeek = weekStart(today);

  const days = await db.learningDay.findMany({
    where: { userId, day: { gte: new Date(`${startOfWeek}T00:00:00Z`) } },
  });
  const secondsByDay = new Map(
    days.map((d) => [d.day.toISOString().slice(0, 10), d.activeSeconds]),
  );
  const weekSeconds = [...secondsByDay.values()].reduce((sum, s) => sum + s, 0);

  const completions = await db.lessonProgress.findMany({
    where: { userId, completedAt: { gte: new Date(Date.now() - 8 * DAY_MS) } },
    select: { completedAt: true },
  });
  const completedDays = completions.map((c) => localDay(timezone, c.completedAt));

  return {
    today,
    weekStart: startOfWeek,
    todayProgress: {
      minutes: Math.floor((secondsByDay.get(today) ?? 0) / 60),
      lessons: completedDays.filter((d) => d === today).length,
    },
    thisWeek: {
      minutes: Math.floor(weekSeconds / 60),
      lessons: completedDays.filter((d) => d >= startOfWeek).length,
    },
  };
}
