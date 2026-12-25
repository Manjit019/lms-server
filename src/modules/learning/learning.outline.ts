import type { Db } from '../../shared/db/tenant.js';

// A course's lessons in the order a learner meets them (sections, then lessons)
export async function outlineLessons(db: Db, courseId: string) {
  const sections = await db.section.findMany({
    where: { courseId },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      lessons: {
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, title: true, type: true },
      },
    },
  });
  return sections.flatMap((s) => s.lessons);
}
