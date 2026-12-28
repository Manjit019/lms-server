import { z } from 'zod';
import { paginationQuerySchema } from '../../shared/pagination.js';
import { courseParamsSchema } from '../courses/courses.schema.js';
import { orgIdParamsSchema } from '../organizations/organizations.schema.js';

const uuid = z.string().uuid();
const int = z.number().int();

export const learnerParamsSchema = courseParamsSchema.extend({ userId: uuid });
export const groupParamsSchema = orgIdParamsSchema.extend({ groupId: uuid });
export const exportParamsSchema = orgIdParamsSchema.extend({ exportId: uuid });

export const rangeQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(366).default(30),
});
export const coursesQuerySchema = z.object({
  sort: z.enum(['enrolled', 'completion', 'title', 'time']).default('enrolled'),
});
export const learnersQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(['all', 'in_progress', 'completed', 'at_risk', 'dropped']).default('all'),
});
export const membersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export const exportBodySchema = z.object({
  report: z.enum(['course_learners', 'org_courses', 'group_members']),
  format: z.enum(['csv', 'pdf']),
  courseId: uuid.optional(),
  groupId: uuid.optional(),
});

export const courseStatSchema = z.object({
  courseId: uuid,
  title: z.string(),
  slug: z.string(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']),
  lessons: int,
  enrolled: int,
  active: int,
  completed: int,
  dropped: int,
  completionRate: z.number(),
  avgProgress: z.number(),
  minutesSpent: int,
  avgMinutesPerLearner: int,
  quizAttempts: int,
  quizPassRate: z.number(),
  avgQuizScore: z.number().nullable(),
  ratingAverage: z.number().nullable(),
  ratingCount: int,
});

const trendPoint = z.object({
  day: z.string(),
  enrollments: int,
  completions: int,
  lessonsCompleted: int,
  quizAttempts: int,
  quizPassed: int,
  certificatesIssued: int,
});
const orgTrendPoint = trendPoint.extend({ activeLearners: int, activeSeconds: int });

export const courseSummarySchema = z.object({
  stats: courseStatSchema,
  progressDistribution: z.array(z.object({ range: z.string(), learners: int })),
  lessons: z.array(
    z.object({
      lessonId: uuid,
      title: z.string(),
      type: z.enum(['TEXT', 'VIDEO', 'QUIZ']),
      position: int,
      completions: int,
      completionRate: z.number(),
      viewers: int,
      avgMinutes: z.number(),
    }),
  ),
  trend: z.array(trendPoint),
});

export const quizzesSchema = z.array(
  z.object({
    quizId: uuid,
    lessonTitle: z.string(),
    passingPercent: int,
    attempts: int,
    learners: int,
    passRate: z.number(),
    avgScore: z.number().nullable(),
    avgAttemptsToPass: z.number().nullable(),
    questions: z.array(
      z.object({ questionId: uuid, prompt: z.string(), answered: int, correctRate: z.number() }),
    ),
  }),
);

export const learnersSchema = z.object({
  items: z.array(
    z.object({
      userId: uuid,
      name: z.string(),
      email: z.string(),
      status: z.enum(['ACTIVE', 'COMPLETED', 'DROPPED']),
      enrolledAt: z.string(),
      completedAt: z.string().nullable(),
      lessonsCompleted: int,
      totalLessons: int,
      progressPercent: int,
      lastActiveAt: z.string().nullable(),
      minutesSpent: int,
      avgQuizScore: z.number().nullable(),
      hasCertificate: z.boolean(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export const learnerDetailSchema = z.object({
  learner: z.object({ id: uuid, name: z.string(), email: z.string() }),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DROPPED']),
  enrolledAt: z.string(),
  completedAt: z.string().nullable(),
  lessons: z.array(
    z.object({
      lessonId: uuid,
      title: z.string(),
      type: z.enum(['TEXT', 'VIDEO', 'QUIZ']),
      completedAt: z.string().nullable(),
      minutesSpent: int,
      lastViewedAt: z.string().nullable(),
    }),
  ),
  quizAttempts: z.array(
    z.object({
      quizTitle: z.string(),
      attemptNumber: int,
      scorePercent: int,
      passed: z.boolean(),
      submittedAt: z.string().nullable(),
    }),
  ),
});

export const overviewSchema = z.object({
  totals: z.object({
    learners: int,
    courses: int,
    enrollments: int,
    completions: int,
    completionRate: z.number(),
    certificatesIssued: int,
    quizAttempts: int,
    quizPassRate: z.number(),
  }),
  engagement: z.object({
    enrolledLearners: int,
    activeLast7Days: int,
    activeLast30Days: int,
    enrolledBuckets: z.object({ active7: int, active30: int, older: int, never: int }),
  }),
  trend: z.array(orgTrendPoint),
  topCourses: z.array(courseStatSchema),
});

export const orgCoursesSchema = z.array(courseStatSchema);

export const instructorSchema = z.object({
  totals: z.object({
    courses: int,
    enrolled: int,
    completed: int,
    completionRate: z.number(),
    minutesSpent: int,
    needAttention: int, // learners with no activity for two weeks
  }),
  courses: z.array(courseStatSchema),
});

export const groupAnalyticsSchema = z.object({
  summary: z.object({
    group: z.object({ id: uuid, name: z.string(), kind: z.enum(['DEPARTMENT', 'TEAM', 'CLASS']) }),
    memberCount: int,
    enrollments: z.object({ active: int, completed: int, dropped: int }),
    completionRate: z.number(),
    lessonsCompleted: int,
    activeLearners30d: int,
    minutes30d: int,
    certificatesIssued: int,
  }),
  members: z.object({
    items: z.array(
      z.object({
        userId: uuid,
        name: z.string(),
        email: z.string(),
        activeCourses: int,
        completedCourses: int,
        lessonsCompleted: int,
        minutes30d: int,
        lastActiveDay: z.string().nullable(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
});

export const myQuizPerformanceSchema = z.array(
  z.object({
    quizId: uuid,
    quizTitle: z.string(),
    courseTitle: z.string(),
    passingPercent: int,
    attempts: int,
    bestScore: int,
    latestScore: int,
    passed: z.boolean(),
    history: z.array(
      z.object({
        attemptNumber: int,
        scorePercent: int,
        passed: z.boolean(),
        submittedAt: z.string().nullable(),
      }),
    ),
  }),
);

export const exportSchema = z.object({
  id: uuid,
  report: z.string(),
  format: z.string(),
  status: z.enum(['PENDING', 'PROCESSING', 'READY', 'FAILED']),
  fileName: z.string().nullable(),
  sizeBytes: int.nullable(),
  rowCount: int.nullable(),
  truncated: z.boolean(),
  error: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export const exportListSchema = z.array(exportSchema);
export const downloadSchema = z.object({ url: z.string(), expiresInSeconds: int });

export { courseParamsSchema, orgIdParamsSchema };
