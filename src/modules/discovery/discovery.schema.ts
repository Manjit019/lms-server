import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { localeSchema } from '../../shared/validation.js';
import { courseDetailSchema, levelSchema } from '../catalog/catalog.schema.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const SORTS = ['relevance', 'newest', 'popular', 'rating', 'title'] as const;

export const catalogQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().toLowerCase().max(60).optional(), // category slug
  tag: z.string().trim().toLowerCase().max(30).optional(),
  level: levelSchema.optional(),
  language: localeSchema.optional(),
  instructor: z.string().uuid().optional(),
  sort: z.enum(SORTS).optional(),
  page: z.coerce.number().int().min(1).max(100).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

const ratingSummary = z.object({
  average: z.number().nullable(),
  count: z.number().int(),
  distribution: z.array(z.number().int()).length(5), // 1 star ... 5 stars
});

export const courseCardSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  level: levelSchema.nullable(),
  language: z.string(),
  tags: z.array(z.string()),
  thumbnailUrl: z.string().nullable(),
  publishedAt: z.string().nullable(),
  rating: z.object({ average: z.number().nullable(), count: z.number().int() }),
  learnerCount: z.number().int(),
  lessonCount: z.number().int(),
  durationSeconds: z.number().int(),
  featured: z.boolean(),
  instructors: z.array(z.object({ userId: z.string().uuid(), name: z.string() })),
  categories: z.array(z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() })),
  // Only present for signed-in members
  myEnrollment: z.enum(['ACTIVE', 'COMPLETED', 'DROPPED']).nullable().optional(),
});

export const catalogPageSchema = z.object({
  items: z.array(courseCardSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
});

export const cardListSchema = z.array(courseCardSchema);
export const featuredBodySchema = z.object({ featured: z.boolean() });

// Reviews

export const reviewBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(100).optional(),
  body: z.string().trim().max(2000).optional(),
});

export const reviewParamsSchema = courseParamsSchema.extend({ reviewId: z.string().uuid() });
export const listReviewsQuerySchema = paginationQuerySchema;

export const reviewSchema = z.object({
  id: z.string().uuid(),
  rating: z.number().int(),
  title: z.string().nullable(),
  body: z.string().nullable(),
  author: z.object({ name: z.string(), avatarUrl: z.string().nullable() }),
  createdAt: z.string(),
  updatedAt: z.string(),
  mine: z.boolean(),
});

export const reviewListSchema = z.object({
  summary: ratingSummary,
  items: z.array(reviewSchema),
  nextCursor: z.string().nullable(),
});

// Public catalog

export const orgSlugParamsSchema = z.object({ orgSlug: z.string().min(1).max(60) });
export const publicCourseParamsSchema = orgSlugParamsSchema.extend({
  courseSlug: z.string().min(1).max(80),
});
export const publicLessonParamsSchema = publicCourseParamsSchema.extend({
  lessonId: z.string().uuid(),
});

export const publicOrgSchema = z.object({
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  logoUrl: z.string().nullable(),
  primaryColor: z.string(),
  language: z.string(),
  supportEmail: z.string().nullable(),
  website: z.string().nullable(),
});

export const publicCourseSchema = courseDetailSchema.extend({
  rating: ratingSummary,
  learnerCount: z.number().int(),
  outline: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      position: z.number().int(),
      lessons: z.array(
        z.object({
          id: z.string().uuid(),
          title: z.string(),
          type: z.enum(['TEXT', 'VIDEO', 'QUIZ']),
          durationSeconds: z.number().nullable(),
          isPreview: z.boolean(),
        }),
      ),
    }),
  ),
});

export const previewLessonSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  type: z.enum(['TEXT', 'VIDEO', 'QUIZ']),
  content: z.string().nullable(),
  videoUrl: z.string().nullable(),
  durationSeconds: z.number().nullable(),
});

export { orgIdParamsSchema, courseParamsSchema };
