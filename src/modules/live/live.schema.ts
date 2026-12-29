import { z } from 'zod';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

const uuid = z.string().uuid();
const int = z.number().int();

export const sessionParamsSchema = orgIdParamsSchema.extend({ sessionId: uuid });

export const createSessionBodySchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).optional(),
  startsAt: z.coerce.date(),
  durationMinutes: int.min(15).max(480),
  mode: z.enum(['LECTURE', 'DISCUSSION', 'BROADCAST']).default('LECTURE'),
  maxParticipants: int.min(2).max(500).default(100),
});

export const updateSessionBodySchema = createSessionBodySchema.partial().omit({});

export const listQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const sessionSchema = z.object({
  id: uuid,
  courseId: uuid,
  courseTitle: z.string(),
  hostId: uuid.nullable(),
  title: z.string(),
  description: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  mode: z.enum(['LECTURE', 'DISCUSSION', 'BROADCAST']),
  maxParticipants: int,
  chatEnabled: z.boolean(),
  status: z.enum(['SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED']),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});
export const sessionListSchema = z.array(sessionSchema);

export const joinSchema = z.object({
  url: z.string(),
  token: z.string(),
  roomName: z.string(),
  role: z.enum(['host', 'participant']),
  canPublish: z.boolean(),
  expiresInSeconds: int,
});

export const attendanceSchema = z.object({
  summary: z.object({ invited: int, attended: int, attendanceRate: z.number() }),
  learners: z.array(
    z.object({
      userId: uuid,
      name: z.string(),
      email: z.string(),
      attended: z.boolean(),
      minutes: int,
      attendancePercent: int,
      joinCount: int,
      firstJoinedAt: z.string().nullable(),
      lastLeftAt: z.string().nullable(),
    }),
  ),
});

export { courseParamsSchema, orgIdParamsSchema };
