import { z } from "zod";
import { orgIdParamsSchema } from "../organizations/organizations.schema.js";
import { pageSchema, paginationQuerySchema } from "../../shared/pagination.js";

export const courseStatusSchema = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]);

export const courseParamsSchema = orgIdParamsSchema.extend({
  courseId: z.string().uuid(),
});

const title = z.string().trim().min(3).max(200);
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(80)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Use lowercase letters, numbers and hyphens",
  );
const summary = z.string().trim().max(2000);

export const createCourseBodySchema = z.object({
  title,
  slug,
  summary: summary.optional(),
});

export const updateCourseBodySchema = z
  .object({ title, slug, summary: summary.nullable() })
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Provide at least one field");

export const updateStatusBodySchema = z.object({ status: courseStatusSchema });

export const listCoursesQuerySchema = paginationQuerySchema.extend({
  status: courseStatusSchema.optional(),
});

export const courseSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  title: z.string(),
  slug: z.string(),
  summary: z.string().nullable(),
  status: courseStatusSchema,
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const coursePageSchema = pageSchema(courseSchema);