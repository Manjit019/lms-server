import type { OrgRole, PrismaClient } from '../../generated/prisma/client.js';
import type { StorageService } from '../../infra/storage/storage.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/app-error.js';
import { signedImageUrl } from '../../shared/files/images.js';
import { toPage } from '../../shared/pagination.js';
import { requireContentAccess, requireVisibleCourse } from '../courses/courses.access.js';
import { curriculumRepository } from '../curriculum/curriculum.repository.js';
import { outlineLessons } from './learning.outline.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

const MAX_NOTES_PER_LESSON = 200;

type NoteRow = {
  id: string;
  lessonId: string;
  body: string;
  videoSeconds: number | null;
  createdAt: Date;
  updatedAt: Date;
};

const toNote = (n: NoteRow) => ({
  id: n.id,
  lessonId: n.lessonId,
  body: n.body,
  videoSeconds: n.videoSeconds,
  createdAt: n.createdAt.toISOString(),
  updatedAt: n.updatedAt.toISOString(),
});

export function createLibraryService(deps: { prisma: PrismaClient; storage: StorageService }) {
  const { prisma, storage } = deps;
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function requireLessonAccess(db: Db, ctx: Ctx, courseId: string, lessonId: string) {
    const lesson = await curriculumRepository.findLesson(db, courseId, lessonId);
    if (lesson?.isPreview) await requireVisibleCourse(db, ctx, courseId);
    else await requireContentAccess(db, ctx, courseId);
    if (!lesson) throw new NotFoundError('Lesson not found');
    return lesson;
  }

  return {
    // Bookmarks
    bookmarkCourse(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        await db.courseBookmark.upsert({
          where: { courseId_userId: { courseId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, courseId, userId: ctx.userId },
          update: {},
        });
      });
    },

    unbookmarkCourse(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await db.courseBookmark.deleteMany({ where: { courseId, userId: ctx.userId } });
      });
    },

    bookmarkLesson(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        if (!(await curriculumRepository.findLesson(db, courseId, lessonId))) {
          throw new NotFoundError('Lesson not found');
        }
        await db.lessonBookmark.upsert({
          where: { lessonId_userId: { lessonId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, courseId, lessonId, userId: ctx.userId },
          update: {},
        });
      });
    },

    unbookmarkLesson(ctx: Ctx, lessonId: string) {
      return run(ctx, async (db) => {
        await db.lessonBookmark.deleteMany({ where: { lessonId, userId: ctx.userId } });
      });
    },

    listBookmarks(ctx: Ctx) {
      return run(ctx, async (db) => {
        const courseRows = await db.courseBookmark.findMany({
          where: { userId: ctx.userId },
          orderBy: { createdAt: 'desc' },
          take: 100,
        });
        const lessonRows = await db.lessonBookmark.findMany({
          where: { userId: ctx.userId },
          orderBy: { createdAt: 'desc' },
          take: 100,
        });

        // Only courses that are still published are shown
        const courseIds = [...new Set([...courseRows, ...lessonRows].map((r) => r.courseId))];
        const courses = await db.course.findMany({
          where: { id: { in: courseIds }, status: 'PUBLISHED' },
          select: { id: true, title: true, slug: true, thumbnailKey: true },
        });
        const courseById = new Map(courses.map((c) => [c.id, c]));
        const lessons = await db.lesson.findMany({
          where: { id: { in: lessonRows.map((r) => r.lessonId) } },
          select: { id: true, title: true },
        });
        const lessonTitle = new Map(lessons.map((l) => [l.id, l.title]));

        return {
          courses: await Promise.all(
            courseRows.flatMap((r) => {
              const course = courseById.get(r.courseId);
              return course
                ? [
                    (async () => ({
                      courseId: course.id,
                      title: course.title,
                      slug: course.slug,
                      thumbnailUrl: await signedImageUrl(storage, course.thumbnailKey),
                      bookmarkedAt: r.createdAt.toISOString(),
                    }))(),
                  ]
                : [];
            }),
          ),
          lessons: lessonRows.flatMap((r) => {
            const course = courseById.get(r.courseId);
            return course
              ? [
                  {
                    lessonId: r.lessonId,
                    title: lessonTitle.get(r.lessonId) ?? '',
                    courseId: course.id,
                    courseTitle: course.title,
                    bookmarkedAt: r.createdAt.toISOString(),
                  },
                ]
              : [];
          }),
        };
      });
    },

    // Notes (private to the learner)

    listNotes(ctx: Ctx, courseId: string, lessonId: string) {
      return run(ctx, async (db) => {
        await requireLessonAccess(db, ctx, courseId, lessonId);
        const rows = await db.lessonNote.findMany({
          where: { lessonId, userId: ctx.userId },
          orderBy: [{ videoSeconds: 'asc' }, { id: 'asc' }],
        });
        return rows.map(toNote);
      });
    },

    createNote(
      ctx: Ctx,
      courseId: string,
      lessonId: string,
      input: { body: string; videoSeconds?: number | null },
    ) {
      return run(ctx, async (db) => {
        await requireLessonAccess(db, ctx, courseId, lessonId);
        if (
          (await db.lessonNote.count({ where: { lessonId, userId: ctx.userId } })) >=
          MAX_NOTES_PER_LESSON
        ) {
          throw new BadRequestError(
            `You can keep at most ${MAX_NOTES_PER_LESSON} notes per lesson`,
          );
        }
        const note = await db.lessonNote.create({
          data: {
            orgId: ctx.orgId,
            courseId,
            lessonId,
            userId: ctx.userId,
            body: input.body,
            videoSeconds: input.videoSeconds ?? null,
          },
        });
        return toNote(note);
      });
    },

    updateNote(
      ctx: Ctx,
      courseId: string,
      noteId: string,
      input: { body?: string; videoSeconds?: number | null },
    ) {
      return run(ctx, async (db) => {
        const existing = await db.lessonNote.findFirst({
          where: { id: noteId, courseId, userId: ctx.userId },
        });
        if (!existing) throw new NotFoundError('Note not found');
        return toNote(await db.lessonNote.update({ where: { id: noteId }, data: input }));
      });
    },

    deleteNote(ctx: Ctx, courseId: string, noteId: string) {
      return run(ctx, async (db) => {
        const { count } = await db.lessonNote.deleteMany({
          where: { id: noteId, courseId, userId: ctx.userId },
        });
        if (count === 0) throw new NotFoundError('Note not found');
      });
    },

    myNotes(ctx: Ctx, query: { limit: number; cursor?: string; courseId?: string }) {
      return run(ctx, async (db) => {
        const rows = await db.lessonNote.findMany({
          where: { userId: ctx.userId, ...(query.courseId && { courseId: query.courseId }) },
          orderBy: { id: 'desc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
        });
        const page = toPage(rows, query.limit);

        const courses = await db.course.findMany({
          where: { id: { in: [...new Set(page.items.map((n) => n.courseId))] } },
          select: { id: true, title: true },
        });
        const lessons = await db.lesson.findMany({
          where: { id: { in: [...new Set(page.items.map((n) => n.lessonId))] } },
          select: { id: true, title: true },
        });
        const courseTitle = new Map(courses.map((c) => [c.id, c.title]));
        const lessonTitle = new Map(lessons.map((l) => [l.id, l.title]));

        return {
          items: page.items.map((n) => ({
            ...toNote(n),
            courseId: n.courseId,
            courseTitle: courseTitle.get(n.courseId) ?? '',
            lessonTitle: lessonTitle.get(n.lessonId) ?? '',
          })),
          nextCursor: page.nextCursor,
        };
      });
    },

    // Downloadable resources

    // Every attachment in the course, in lesson order. Downloading uses the existing
    // attachment download endpoint.
    resources(ctx: Ctx, courseId: string) {
      return run(ctx, async (db) => {
        await requireContentAccess(db, ctx, courseId);
        const attachments = await db.attachment.findMany({ where: { courseId } });
        const lessons = await outlineLessons(db, courseId);
        const rank = new Map(lessons.map((l, index) => [l.id, index]));
        const title = new Map(lessons.map((l) => [l.id, l.title]));

        return attachments
          .sort(
            (a, b) =>
              (rank.get(a.lessonId) ?? 0) - (rank.get(b.lessonId) ?? 0) || (a.id < b.id ? -1 : 1),
          )
          .map((a) => ({
            attachmentId: a.id,
            lessonId: a.lessonId,
            lessonTitle: title.get(a.lessonId) ?? '',
            fileName: a.fileName,
            contentType: a.contentType,
            sizeBytes: a.sizeBytes,
          }));
      });
    },
  };
}
