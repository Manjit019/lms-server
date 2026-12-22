import { z } from 'zod';
import { courseParamsSchema } from '../courses/courses.schema.js';

export const attachmentParamsSchema = courseParamsSchema.extend({
  attachmentId: z.string().uuid(),
});

export const ALLOWED_CONTENT_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/zip',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export const attachmentSchema = z.object({
  id: z.string().uuid(),
  lessonId: z.string().uuid(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number(),
  createdAt: z.string(),
});

export const downloadSchema = z.object({
  url: z.string().url(),
  expiresInSeconds: z.number(),
});
