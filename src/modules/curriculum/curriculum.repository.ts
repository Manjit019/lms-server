import type { LessonType } from '../../generated/prisma/enums.js';
import type { Db } from '../../shared/db/tenant.js';

export const curriculumRepository = {
  async lockCourse(db: Db, courseId: string) {
    const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT id FROM courses WHERE id = ${courseId}::uuid FOR UPDATE`;
    return rows.length > 0;
  },

  outline: (db: Db, courseId: string) =>
    db.section.findMany({
      where: { courseId },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: {
        lessons: {
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            sectionId: true,
            title: true,
            type: true,
            durationSeconds: true,
            position: true,
            isPreview: true,
          },
        },
      },
    }),

  findSection: (db: Db, courseId: string, sectionId: string) =>
    db.section.findFirst({ where: { id: sectionId, courseId } }),

  listSectionPositions: (db: Db, courseId: string) =>
    db.section.findMany({
      where: { courseId },
      select: { id: true, position: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    }),

  async nextSectionPosition(db: Db, courseId: string) {
    const result = await db.section.aggregate({
      where: { courseId },
      _max: { position: true },
    });
    return (result._max.position ?? -1) + 1;
  },

  createSection: (
    db: Db,
    data: { orgId: string; courseId: string; title: string; position: number },
  ) => db.section.create({ data }),

  updateSection: (db: Db, id: string, data: { title?: string; position?: number }) =>
    db.section.update({ where: { id }, data }),

  deleteSection: (db: Db, id: string) => db.section.delete({ where: { id } }),

  findLesson: (db: Db, courseId: string, lessonId: string) =>
    db.lesson.findFirst({ where: { id: lessonId, courseId } }),

  listLessonPositions: (db: Db, sectionId: string) =>
    db.lesson.findMany({
      where: { sectionId },
      select: { id: true, position: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    }),

  async nextLessonPosition(db: Db, sectionId: string) {
    const result = await db.lesson.aggregate({
      where: { sectionId },
      _max: { position: true },
    });
    return (result._max.position ?? -1) + 1;
  },

  createLesson: (
    db: Db,
    data: {
      orgId: string;
      courseId: string;
      sectionId: string;
      position: number;
      title: string;
      type: LessonType;
      content?: string;
      videoUrl?: string;
      durationSeconds?: number;
    },
  ) => db.lesson.create({ data }),

  updateLesson: (
    db: Db,
    id: string,
    data: {
      title?: string;
      content?: string | null;
      videoUrl?: string | null;
      durationSeconds?: number | null;
      sectionId?: string;
      position?: number;
      isPreview?: boolean;
    },
  ) => db.lesson.update({ where: { id }, data }),

  deleteLesson: (db: Db, id: string) => db.lesson.delete({ where: { id } }),
};
