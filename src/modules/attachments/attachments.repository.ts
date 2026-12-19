import type { Db } from "../../shared/db/tenant.js";

export const attachmentsRepository = {
  create: (
    db: Db,
    data: {
      id: string;
      orgId: string;
      courseId: string;
      lessonId: string;
      uploadedById: string;
      storageKey: string;
      fileName: string;
      contentType: string;
      sizeBytes: number;
    },
  ) => db.attachment.create({ data }),

  listByLesson: (db: Db, courseId: string, lessonId: string) =>
    db.attachment.findMany({
      where: { courseId, lessonId },
      orderBy: { id: "asc" },
    }),

  countByLesson: (db: Db, lessonId: string) =>
    db.attachment.count({ where: { lessonId } }),

  findById: (db: Db, courseId: string, id: string) =>
    db.attachment.findFirst({ where: { id, courseId } }),

  delete: (db: Db, id: string) => db.attachment.delete({ where: { id } }),
  
};
