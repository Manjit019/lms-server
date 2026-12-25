import { z } from 'zod';
import { courseParamsSchema } from '../courses/courses.schema.js';

export const sectionParamsSchema = courseParamsSchema.extend({
  sectionId: z.string().uuid(),
});
export const lessonParamsSchema = courseParamsSchema.extend({
  lessonId: z.string().uuid(),
});

export const lessonTypeSchema = z.enum(['TEXT', 'VIDEO', 'QUIZ']);

const title = z.string().trim().min(1).max(200);
const content = z.string().max(100_000);
const duration = z.number().int().positive().max(86_400);
const videoUrl = z
  .string()
  .trim()
  .url()
  .max(2000)
  .refine((url) => url.startsWith('https://'), 'Video URL must use https');

export const sectionBodySchema = z.object({ title });

export const createLessonBodySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('TEXT'), title, content }),
  z.object({
    type: z.literal('VIDEO'),
    title,
    videoUrl,
    durationSeconds: duration.optional(),
    content: content.optional(),
  }),
]);

// The lesson type can't change; sectionId moves the lesson to the end of another section
export const updateLessonBodySchema = z
  .object({
    title,
    content: content.nullable(),
    videoUrl: videoUrl.nullable(),
    durationSeconds: duration.nullable(),
    sectionId: z.string().uuid(),
    isPreview: z.boolean(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field');

export const reorderBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

export const sectionSchema = z.object({
  id: z.string().uuid(),
  courseId: z.string().uuid(),
  title: z.string(),
  position: z.number(),
});

export const lessonSummarySchema = z.object({
  id: z.string().uuid(),
  sectionId: z.string().uuid(),
  title: z.string(),
  type: lessonTypeSchema,
  durationSeconds: z.number().nullable(),
  position: z.number(),
  isPreview: z.boolean(),
});

export const outlineSchema = z.object({
  courseId: z.string().uuid(),
  sections: z.array(sectionSchema.extend({ lessons: z.array(lessonSummarySchema) })),
});

export const lessonSchema = lessonSummarySchema.extend({
  courseId: z.string().uuid(),
  content: z.string().nullable(),
  videoUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
