import { z } from 'zod';
import { sessionParamsSchema } from './live.schema.js';

const uuid = z.string().uuid();
const int = z.number().int();

export const guestParamsSchema = sessionParamsSchema.extend({ userId: uuid });
export const viewerParamsSchema = z.object({ token: z.string().min(20).max(80) });

export const streamSchema = z.object({
  status: z.enum(['OFFLINE', 'STARTING', 'LIVE', 'ENDING', 'ENDED', 'FAILED']),
  streamId: uuid.nullable(),
  startedAt: z.string().nullable(),
  viewers: int.nullable(), // current viewers: staff only
  uniqueViewers: int.nullable(), // total after the stream ends: staff only
  error: z.string().nullable(), // staff only
});

export const watchSchema = z.object({ playlistUrl: z.string(), expiresInSeconds: int });
export const okSchema = z.object({ ok: z.literal(true) });
