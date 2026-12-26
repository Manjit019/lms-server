import { z } from 'zod';
import { cardListSchema } from '../discovery/discovery.schema.js';
import { continueSchema, recentSchema, statsSchema } from './learning.schema.js';

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-31')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date');

export const courseGoalBodySchema = z.object({ dueDate: isoDay });

export const weeklyGoalBodySchema = z
  .object({
    minutes: z.number().int().min(5).max(10_080).nullable(),
    lessons: z.number().int().min(1).max(200).nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide minutes, lessons or both');

const weeklyView = z.object({
  minutesTarget: z.number().int().nullable(),
  lessonsTarget: z.number().int().nullable(),
  minutes: z.number().int(),
  lessons: z.number().int(),
  minutesPercent: z.number().int().nullable(),
  lessonsPercent: z.number().int().nullable(),
  achieved: z.boolean(),
  weekStart: z.string(),
  daysLeft: z.number().int(),
});

const courseGoalView = z.object({
  courseId: z.string().uuid(),
  courseTitle: z.string(),
  courseSlug: z.string(),
  dueDate: z.string(),
  status: z.enum(['ON_TRACK', 'BEHIND', 'MISSED', 'ACHIEVED']),
  percent: z.number().int(),
  expectedPercent: z.number().int(),
  lessonsRemaining: z.number().int(),
  daysLeft: z.number().int(),
  lessonsPerDayNeeded: z.number(),
});

export const goalsSchema = z.object({
  weekly: weeklyView.nullable(),
  courses: z.array(courseGoalView),
});

export const dashboardSchema = z.object({
  continueLearning: continueSchema,
  stats: statsSchema,
  goals: goalsSchema,
  recent: recentSchema,
  bookmarks: z.object({ courses: z.number().int(), lessons: z.number().int() }),
  recommended: cardListSchema,
  unreadNotifications: z.number().int(),
});
