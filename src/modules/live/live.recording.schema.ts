import { z } from 'zod';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';
import { sessionParamsSchema } from './live.schema.js';

const uuid = z.string().uuid();
const int = z.number().int();

export const recordingParamsSchema = sessionParamsSchema.extend({ recordingId: uuid });
export const lessonRecordingsParamsSchema = orgIdParamsSchema.extend({
  courseId: uuid,
  lessonId: uuid,
});

export const recordingPatchSchema = z.object({
  published: z.boolean().optional(),
  lessonId: uuid.nullable().optional(),
});

export const recordingSchema = z.object({
  id: uuid,
  sessionId: uuid,
  sessionTitle: z.string(),
  status: z.enum(['STARTING', 'RECORDING', 'PROCESSING', 'READY', 'FAILED']),
  published: z.boolean(),
  lessonId: uuid.nullable(),
  durationSeconds: int.nullable(),
  sizeBytes: z.number().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  error: z.string().nullable(), // staff only
});
export const recordingListSchema = z.array(recordingSchema);

export const playbackSchema = z.object({ url: z.string(), expiresInSeconds: int });
export const deletedSchema = z.object({ ok: z.literal(true) });
