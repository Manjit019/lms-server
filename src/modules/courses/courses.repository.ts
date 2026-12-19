import { CourseStatus } from "../../generated/prisma/enums.js";
import { Db } from "../../shared/db/tenant.js";


export const coursesRepository = {
  create: (
    db: Db,
    data: {
      orgId: string;
      title: string;
      slug: string;
      summary?: string;
      createdById: string;
    },
  ) => db.course.create({ data }),

  findById: (db: Db, id: string) => db.course.findUnique({ where: { id } }),

  list: (
    db: Db,
    args: { status?: CourseStatus; limit: number; cursor?: string },
  ) =>
    db.course.findMany({
      where: { status: args.status },
      orderBy: { id: "desc" },
      take: args.limit + 1,
      ...(args.cursor && { cursor: { id: args.cursor }, skip: 1 }),
    }),

  update: (
    db: Db,
    id: string,
    data: {
      title?: string;
      slug?: string;
      summary?: string | null;
      status?: CourseStatus;
      publishedAt?: Date;
    },
  ) => db.course.update({ where: { id }, data }),

  delete: (db: Db, id: string) => db.course.delete({ where: { id } }),
};