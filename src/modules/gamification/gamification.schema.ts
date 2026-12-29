import { z } from 'zod';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

const int = z.number().int();

export const leaderboardQuerySchema = z.object({
  scope: z.enum(['org', 'course', 'group']).default('org'),
  id: z.string().uuid().optional(),
  period: z.enum(['week', 'month', 'all']).default('week'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const privacyBodySchema = z.object({ showOnLeaderboards: z.boolean() });
export const privacySchema = privacyBodySchema;

export const meSchema = z.object({
  level: int,
  xp: int,
  xpIntoLevel: int,
  xpForNextLevel: int,
  streakDays: int,
  showOnLeaderboards: z.boolean(),
  leaderboardsEnabled: z.boolean(),
  badges: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      earnedAt: z.string().nullable(),
    }),
  ),
  challenges: z.array(
    z.object({
      id: z.string(),
      period: z.enum(['daily', 'weekly']),
      title: z.string(),
      xp: int,
      target: int,
      progress: int,
      completed: z.boolean(),
    }),
  ),
});

export const leaderboardSchema = z.object({
  scope: z.enum(['org', 'course', 'group']),
  period: z.enum(['week', 'month', 'all']),
  entries: z.array(
    z.object({
      rank: int,
      userId: z.string().uuid(),
      name: z.string(),
      xp: int,
      isMe: z.boolean(),
    }),
  ),
});

export { orgIdParamsSchema };
