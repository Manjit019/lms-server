import type { Db } from '../../shared/db/tenant.js';

export const averageOf = (sum: number, count: number) =>
  count > 0 ? Math.round((sum / count) * 10) / 10 : null;

export async function ratingSummary(db: Db, courseId: string) {
  const course = await db.course.findUnique({
    where: { id: courseId },
    select: { ratingCount: true, ratingSum: true },
  });

  const groups = await db.courseReview.groupBy({
    by: ['rating'],
    where: { courseId },
    _count: { _all: true },
  });
  const count = course?.ratingCount ?? 0;

  return {
    average: averageOf(course?.ratingSum ?? 0, count),
    count,
    distribution: [1, 2, 3, 4, 5].map(
      (star) => groups.find((g) => g.rating === star)?._count._all ?? 0,
    ),
  };
}
