import { z } from 'zod';
import { localeSchema } from '../../shared/validation.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

export const THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024;

const nonEmpty = (body: object) => Object.keys(body).length > 0;

export const levelSchema = z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS']);

// Categories

export const categoryParamsSchema = orgIdParamsSchema.extend({ categoryId: z.string().uuid() });
export const instructorParamsSchema = orgIdParamsSchema.extend({ userId: z.string().uuid() });

const categorySlug = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens');

export const createCategoryBodySchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: categorySlug,
  description: z.string().trim().max(500).optional(),
  parentId: z.string().uuid().optional(),
  position: z.number().int().min(0).max(9999).optional(),
});

export const updateCategoryBodySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    slug: categorySlug,
    description: z.string().trim().max(500).nullable(),
    parentId: z.string().uuid().nullable(),
    position: z.number().int().min(0).max(9999),
  })
  .partial()
  .refine(nonEmpty, 'Provide at least one field');

export const categoryResponseSchema = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  position: z.number(),
});

const categoryNode = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  position: z.number(),
  courseCount: z.number().int(),
});
export const categoryTreeSchema = z.array(categoryNode.extend({ children: z.array(categoryNode) }));

export const tagSuggestionsSchema = z.array(z.object({ tag: z.string(), count: z.number().int() }));

//Course metadata

const PROMO_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'vimeo.com',
  'player.vimeo.com',
]);

const promoVideoUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && PROMO_HOSTS.has(url.hostname);
    } catch {
      return false;
    }
  }, 'Use an https link to YouTube or Vimeo');

const tag = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,29}$/, 'Tags are lowercase letters, numbers and hyphens (max 30)');

export const updateMetadataBodySchema = z
  .object({
    description: z.string().trim().max(20_000).nullable(),
    level: levelSchema.nullable(),
    language: localeSchema,
    objectives: z.array(z.string().trim().min(1).max(200)).max(12),
    tags: z.array(tag).max(15),
    keywords: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(20),
    promoVideoUrl: promoVideoUrl.nullable(),
  })
  .partial()
  .refine(nonEmpty, 'Provide at least one field');

export const setCategoriesBodySchema = z.object({
  categoryIds: z.array(z.string().uuid()).max(5),
});
export const setPrerequisitesBodySchema = z.object({
  courseIds: z.array(z.string().uuid()).max(10),
});
export const setInstructorsBodySchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(10),
});

export const courseDetailSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  slug: z.string(),
  summary: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']),
  level: levelSchema.nullable(),
  language: z.string(),
  objectives: z.array(z.string()),
  tags: z.array(z.string()),
  keywords: z.array(z.string()),
  thumbnailUrl: z.string().nullable(),
  promoVideoUrl: z.string().nullable(),
  categories: z.array(z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() })),
  instructors: z.array(
    z.object({
      userId: z.string().uuid(),
      name: z.string(),
      headline: z.string().nullable(),
      bio: z.string().nullable(),
      avatarUrl: z.string().nullable(),
    }),
  ),
  prerequisites: z.array(z.object({ id: z.string().uuid(), title: z.string(), slug: z.string() })),
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

//Instructor directory

const instructorProfile = z.object({
  userId: z.string().uuid(),
  name: z.string(),
  headline: z.string().nullable(),
  bio: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  courseCount: z.number().int(),
});
export const instructorListSchema = z.array(instructorProfile);
export const instructorDetailSchema = instructorProfile.extend({
  courses: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      slug: z.string(),
      level: levelSchema.nullable(),
      thumbnailUrl: z.string().nullable(),
    }),
  ),
});

export { courseParamsSchema };
