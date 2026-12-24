import type { Db } from '../../shared/db/tenant.js';

export async function findUnmetPrerequisites(db: Db, courseId: string, userId: string) {
  const prerequisites = await db.coursePrerequisite.findMany({
    where: { courseId },
    include: { prerequisite: { select: { title: true } } },
  });
  if (prerequisites.length === 0) return [];

  const completed = await db.enrollment.findMany({
    where: {
      userId,
      status: 'COMPLETED',
      courseId: { in: prerequisites.map((p) => p.prerequisiteId) },
    },
    select: { courseId: true },
  });
  const done = new Set(completed.map((e) => e.courseId));

  return prerequisites.filter((p) => !done.has(p.prerequisiteId)).map((p) => p.prerequisite.title);
}
