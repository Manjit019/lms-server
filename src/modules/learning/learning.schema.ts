import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { lessonParamsSchema } from '../curriculum/curriculum.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const noteParamsSchema = courseParamsSchema.extend({ noteId: z.string().uuid() });

const lessonType = z.enum(['TEXT', 'VIDEO', 'QUIZ']);

export const positionBodySchema = z.object({
  positionSeconds: z.number().int().min(0).max(86_400),
  activeSeconds: z.number().int().min(0).max(60).optional(),
});

export const viewResponseSchema = z.object({
  positionSeconds: z.number().int(),
  tracked: z.boolean(),
});

export const limitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(10),
});

export const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.string().datetime().optional(),
});

export const recentSchema = z.array(
  z.object({
    courseId: z.string().uuid(),
    courseTitle: z.string(),
    lessonId: z.string().uuid(),
    lessonTitle: z.string(),
    lessonType: lessonType,
    lastViewedAt: z.string(),
    positionSeconds: z.number().int(),
    completed: z.boolean(),
  }),
);

export const continueSchema = z.array(
  z.object({
    courseId: z.string().uuid(),
    courseTitle: z.string(),
    courseSlug: z.string(),
    completedLessons: z.number().int(),
    totalLessons: z.number().int(),
    next: z
      .object({
        lessonId: z.string().uuid(),
        title: z.string(),
        type: lessonType,
        positionSeconds: z.number().int(),
      })
      .nullable(),
  }),
);

export const historySchema = z.object({
  items: z.array(
    z.object({
      type: z.enum(['enrolled', 'lesson_completed', 'quiz_submitted', 'course_completed']),
      at: z.string(),
      courseId: z.string().uuid(),
      courseTitle: z.string(),
      lessonId: z.string().uuid().nullable(),
      lessonTitle: z.string().nullable(),
      scorePercent: z.number().int().nullable(),
      passed: z.boolean().nullable(),
    }),
  ),
  nextBefore: z.string().nullable(),
});

const periodStats = z.object({ minutes: z.number().int(), lessons: z.number().int() });
export const statsSchema = z.object({
  timezone: z.string(),
  streak: z.object({
    current: z.number().int(),
    longest: z.number().int(),
    activeToday: z.boolean(),
  }),
  today: periodStats,
  thisWeek: periodStats,
  totals: z.object({
    minutes: z.number().int(),
    lessonsCompleted: z.number().int(),
    coursesCompleted: z.number().int(),
  }),
});

export const bookmarksSchema = z.object({
  courses: z.array(
    z.object({
      courseId: z.string().uuid(),
      title: z.string(),
      slug: z.string(),
      thumbnailUrl: z.string().nullable(),
      bookmarkedAt: z.string(),
    }),
  ),
  lessons: z.array(
    z.object({
      lessonId: z.string().uuid(),
      title: z.string(),
      courseId: z.string().uuid(),
      courseTitle: z.string(),
      bookmarkedAt: z.string(),
    }),
  ),
});

export const noteBodySchema = z.object({
  body: z.string().trim().min(1).max(10_000),
  videoSeconds: z.number().int().min(0).max(86_400).nullable().optional(),
});

export const updateNoteBodySchema = z
  .object({
    body: z.string().trim().min(1).max(10_000),
    videoSeconds: z.number().int().min(0).max(86_400).nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field');

export const noteSchema = z.object({
  id: z.string().uuid(),
  lessonId: z.string().uuid(),
  body: z.string(),
  videoSeconds: z.number().int().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const myNotesQuerySchema = paginationQuerySchema.extend({
  courseId: z.string().uuid().optional(),
});

export const myNotesSchema = z.object({
  items: z.array(
    noteSchema.extend({
      courseId: z.string().uuid(),
      courseTitle: z.string(),
      lessonTitle: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export const resourcesSchema = z.array(
  z.object({
    attachmentId: z.string().uuid(),
    lessonId: z.string().uuid(),
    lessonTitle: z.string(),
    fileName: z.string(),
    contentType: z.string(),
    sizeBytes: z.number().int(),
  }),
);

export { courseParamsSchema, lessonParamsSchema, orgIdParamsSchema };
