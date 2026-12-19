import type {
  Lesson,
  OrgRole,
  PrismaClient,
  Section,
} from "../../generated/prisma/client.js";
import { hasPermission } from "../../shared/auth/permissions.js";
import { withTenant, type Db } from "../../shared/db/tenant.js";
import {
  BadRequestError,
  NotFoundError,
} from "../../shared/errors/app-error.js";
import { coursesRepository } from "../courses/courses.repository.js";
import { curriculumRepository as repo } from "./curriculum.repository.js";

type Ctx = { orgId: string; role: OrgRole };

const toSection = (s: Section) => ({
  id: s.id,
  courseId: s.courseId,
  title: s.title,
  position: s.position,
});

const toLesson = (l: Lesson) => ({
  id: l.id,
  courseId: l.courseId,
  sectionId: l.sectionId,
  title: l.title,
  type: l.type,
  content: l.content,
  videoUrl: l.videoUrl,
  durationSeconds: l.durationSeconds,
  position: l.position,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
});

export async function requireVisibleCourse(db: Db, ctx: Ctx, courseId: string) {
  const course = await coursesRepository.findById(db, courseId);
  if (
    !course ||
    (course.status !== "PUBLISHED" && !hasPermission(ctx.role, "courses:write"))
  ) {
    throw new NotFoundError("Course not found");
  }
}

// Every edit starts here: confirms the course exists and serializes concurrent edits
async function lockForEdit(db: Db, courseId: string) {
  if (!(await repo.lockCourse(db, courseId)))
    throw new NotFoundError("Course not found");
}

// `ids` must list every existing item exactly once, in the desired order
async function applyOrder(
  existing: { id: string; position: number }[],
  ids: string[],
  save: (id: string, position: number) => Promise<unknown>,
) {
  const known = new Set(existing.map((item) => item.id));
  if (
    ids.length !== known.size ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => known.has(id))
  ) {
    throw new BadRequestError("ids must list every item exactly once");
  }
  const current = new Map(existing.map((item) => [item.id, item.position]));
  for (const [index, id] of ids.entries()) {
    if (current.get(id) !== index) await save(id, index);
  }
}

type CreateLessonInput =
  | { type: "TEXT"; title: string; content: string }
  | {
      type: "VIDEO";
      title: string;
      videoUrl: string;
      durationSeconds?: number;
      content?: string;
    };

export function createCurriculumService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) =>
    withTenant(prisma, ctx.orgId, fn);

  return {
    async outline(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const sections = await repo.outline(db, courseId);
        return {
          courseId,
          sections: sections.map((s) => ({
            ...toSection(s),
            lessons: s.lessons,
          })),
        };
      });
    },

    createSection(ctx: Ctx, courseId: string, input: { title: string }) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const section = await repo.createSection(db, {
          orgId: ctx.orgId,
          courseId,
          title: input.title,
          position: await repo.nextSectionPosition(db, courseId),
        });
        return toSection(section);
      });
    },

    renameSection(
      ctx: Ctx,
      courseId: string,
      sectionId: string,
      input: { title: string },
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await repo.findSection(db, courseId, sectionId))) {
          throw new NotFoundError("Section not found");
        }
        return toSection(
          await repo.updateSection(db, sectionId, { title: input.title }),
        );
      });
    },

    deleteSection(ctx: Ctx, courseId: string, sectionId: string) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await repo.findSection(db, courseId, sectionId))) {
          throw new NotFoundError("Section not found");
        }
        await repo.deleteSection(db, sectionId); // lessons are deleted by the foreign key cascade
      });
    },

    reorderSections(ctx: Ctx, courseId: string, ids: string[]) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const existing = await repo.listSectionPositions(db, courseId);
        await applyOrder(existing, ids, (id, position) =>
          repo.updateSection(db, id, { position }),
        );
      });
    },

    createLesson(
      ctx: Ctx,
      courseId: string,
      sectionId: string,
      input: CreateLessonInput,
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await repo.findSection(db, courseId, sectionId))) {
          throw new NotFoundError("Section not found");
        }
        const fields =
          input.type === "VIDEO"
            ? {
                type: "VIDEO" as const,
                title: input.title,
                content: input.content,
                videoUrl: input.videoUrl,
                durationSeconds: input.durationSeconds,
              }
            : {
                type: "TEXT" as const,
                title: input.title,
                content: input.content,
              };

        const lesson = await repo.createLesson(db, {
          ...fields,
          orgId: ctx.orgId,
          courseId,
          sectionId,
          position: await repo.nextLessonPosition(db, sectionId),
        });
        return toLesson(lesson);
      });
    },

    getLesson(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const lesson = await repo.findLesson(db, courseId, lessonId);
        if (!lesson) throw new NotFoundError("Lesson not found");
        return toLesson(lesson);
      });
    },

    updateLesson(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      input: {
        title?: string;
        content?: string | null;
        videoUrl?: string | null;
        durationSeconds?: number | null;
        sectionId?: string;
      },
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        const existing = await repo.findLesson(db, courseId, lessonId);
        if (!existing) throw new NotFoundError("Lesson not found");

        if (existing.type === "TEXT" && input.videoUrl !== undefined) {
          throw new BadRequestError("Text lessons cannot have a video URL");
        }
        if (existing.type === "TEXT" && input.content === null) {
          throw new BadRequestError("A text lesson needs content");
        }
        if (existing.type === "VIDEO" && input.videoUrl === null) {
          throw new BadRequestError("A video lesson needs a video URL");
        }

        const { sectionId, ...fields } = input;
        let move: { sectionId?: string; position?: number } = {};
        if (sectionId && sectionId !== existing.sectionId) {
          if (!(await repo.findSection(db, courseId, sectionId))) {
            throw new NotFoundError("Section not found");
          }
          move = {
            sectionId,
            position: await repo.nextLessonPosition(db, sectionId),
          };
        }
        return toLesson(
          await repo.updateLesson(db, lessonId, { ...fields, ...move }),
        );
      });
    },

    deleteLesson(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await repo.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError("Lesson not found");
        }
        await repo.deleteLesson(db, lessonId);
      });
    },

    reorderLessons(
      ctx: Ctx,
      courseId: string,
      sectionId: string,
      ids: string[],
    ) {
      return run(ctx, async (db) => {
        await lockForEdit(db, courseId);
        if (!(await repo.findSection(db, courseId, sectionId))) {
          throw new NotFoundError("Section not found");
        }
        const existing = await repo.listLessonPositions(db, sectionId);
        await applyOrder(existing, ids, (id, position) =>
          repo.updateLesson(db, id, { position }),
        );
      });
    },
  };
}
