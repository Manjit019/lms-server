import type { EnrollmentStatus } from "../../generated/prisma/client.js";
import type { Db } from "../../shared/db/tenant.js";

export const enrollmentsRepository = {
  find: (db: Db, courseId: string, userId: string) =>
    db.enrollment.findFirst({ where: { courseId, userId } }),

  create: (db: Db, data: { orgId: string; courseId: string; userId: string }) =>
    db.enrollment.create({ data }),

  update: (
    db: Db,
    id: string,
    data: { status: EnrollmentStatus; completedAt: Date | null },
  ) => db.enrollment.update({ where: { id }, data }),

  async lock(db: Db, courseId: string, userId: string) {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM enrollments
      WHERE course_id = ${courseId}::uuid AND user_id = ${userId}::uuid
      FOR UPDATE`;
    return rows.length > 0;
  },

  list: (
    db: Db,
    args: {
      courseId: string;
      status?: EnrollmentStatus;
      limit: number;
      cursor?: string;
    },
  ) =>
    db.enrollment.findMany({
      where: { courseId: args.courseId, status: args.status },
      orderBy: { id: "desc" },
      take: args.limit + 1,
      include: {
        membership: {
          include: { user: { select: { email: true, name: true } } },
        },
      },
      ...(args.cursor && { cursor: { id: args.cursor }, skip: 1 }),
    }),

  countLessons: (db: Db, courseId: string) =>
    db.lesson.count({ where: { courseId } }),

  async completedLessonIds(db: Db, courseId: string, userId: string) {
    const rows = await db.lessonProgress.findMany({
      where: { courseId, userId },
      select: { lessonId: true },
    });
    return rows.map((r) => r.lessonId);
  },

  async completedCounts(db: Db, courseId: string, userIds: string[]) {
    const groups = await db.lessonProgress.groupBy({
      by: ["userId"],
      where: { courseId, userId: { in: userIds } },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.userId, g._count._all]));
  },

  markComplete: (
    db: Db,
    d: { orgId: string; courseId: string; lessonId: string; userId: string },
  ) =>
    db.lessonProgress.upsert({
      where: { lessonId_userId: { lessonId: d.lessonId, userId: d.userId } },
      update: {},
      create: d,
    }),

  markIncomplete: (db: Db, lessonId: string, userId: string) =>
    db.lessonProgress.deleteMany({ where: { lessonId, userId } }),
};
