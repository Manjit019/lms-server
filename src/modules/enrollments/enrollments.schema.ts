import { z } from "zod";
import { courseParamsSchema } from "../courses/courses.schema.js";
import { pageSchema, paginationQuerySchema } from "../../shared/pagination.js";

export const enrollmentStatusSchema = z.enum([
  "ACTIVE",
  "COMPLETED",
  "DROPPED",
]);

export const enrollmentUserParamsSchema = courseParamsSchema.extend({
  userId: z.string().uuid(),
});

export const enrollBodySchema = z.object({ userId: z.string().uuid() });
export const setProgressBodySchema = z.object({ completed: z.boolean() });

export const listEnrollmentsQuerySchema = paginationQuerySchema.extend({
  status: enrollmentStatusSchema.optional(),
});

export const progressSchema = z.object({
  completedLessons: z.number().int(),
  totalLessons: z.number().int(),
  percent: z.number().int(),
});

export const enrollmentSchema = z.object({
  id: z.string().uuid(),
  courseId: z.string().uuid(),
  userId: z.string().uuid(),
  status: enrollmentStatusSchema,
  enrolledAt: z.string(),
  completedAt: z.string().nullable(),
  progress: progressSchema,
});

export const myEnrollmentSchema = enrollmentSchema.extend({
  completedLessonIds: z.array(z.string().uuid()),
});

export const rosterPageSchema = pageSchema(
  enrollmentSchema.extend({ email: z.string(), name: z.string() }),
);

export const progressResponseSchema = z.object({
  status: enrollmentStatusSchema,
  progress: progressSchema,
});