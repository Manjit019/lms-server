import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db/tenant.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { outlineLessons } from '../learning/learning.outline.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const AT_RISK_DAYS = 14;

// One decimal place
const pct = (part: number, whole: number) =>
  whole > 0 ? Math.round((part * 1000) / whole) / 10 : 0;
const minutesOf = (seconds: number | null | undefined) => Math.round((seconds ?? 0) / 60);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const isoDate = (date: Date | null) => (date ? date.toISOString() : null);

// Courses

export async function courseStats(db: Db, courseIds: string[]) {
  if (courseIds.length === 0) return [];
  const where = { courseId: { in: courseIds } };

  const courses = await db.course.findMany({
    where: { id: { in: courseIds } },
    select: { id: true, title: true, slug: true, status: true, ratingCount: true, ratingSum: true },
  });
  const enrollments = await db.enrollment.groupBy({
    by: ['courseId', 'status'],
    where,
    _count: { _all: true },
  });
  const lessons = await db.lesson.groupBy({ by: ['courseId'], where, _count: { _all: true } });
  const done = await db.lessonProgress.groupBy({
    by: ['courseId'],
    where: { ...where, enrollment: { status: { not: 'DROPPED' } } },
    _count: { _all: true },
  });
  const time = await db.lessonActivity.groupBy({
    by: ['courseId'],
    where,
    _sum: { timeSpentSeconds: true },
  });
  const attempts = await db.quizAttempt.groupBy({
    by: ['courseId'],
    where: { ...where, status: 'SUBMITTED' },
    _count: { _all: true },
    _avg: { scorePercent: true },
  });
  const passed = await db.quizAttempt.groupBy({
    by: ['courseId'],
    where: { ...where, status: 'SUBMITTED', passed: true },
    _count: { _all: true },
  });

  return courses.map((c) => {
    const count = (status: 'ACTIVE' | 'COMPLETED' | 'DROPPED') =>
      enrollments.find((e) => e.courseId === c.id && e.status === status)?._count._all ?? 0;
    const active = count('ACTIVE');
    const completed = count('COMPLETED');
    const enrolled = active + completed;
    const lessonCount = lessons.find((l) => l.courseId === c.id)?._count._all ?? 0;
    const completions = done.find((d) => d.courseId === c.id)?._count._all ?? 0;
    const minutesSpent = minutesOf(time.find((t) => t.courseId === c.id)?._sum.timeSpentSeconds);
    const attemptRow = attempts.find((a) => a.courseId === c.id);
    const quizAttempts = attemptRow?._count._all ?? 0;
    const avgScore = attemptRow?._avg.scorePercent;

    return {
      courseId: c.id,
      title: c.title,
      slug: c.slug,
      status: c.status,
      lessons: lessonCount,
      enrolled,
      active,
      completed,
      dropped: count('DROPPED'),
      completionRate: pct(completed, enrolled),
      avgProgress: Math.min(100, pct(completions, lessonCount * enrolled)),
      minutesSpent,
      avgMinutesPerLearner: enrolled > 0 ? Math.round(minutesSpent / enrolled) : 0,
      quizAttempts,
      quizPassRate: pct(passed.find((p) => p.courseId === c.id)?._count._all ?? 0, quizAttempts),
      avgQuizScore: avgScore === null || avgScore === undefined ? null : Math.round(avgScore),
      ratingAverage: c.ratingCount > 0 ? Math.round((c.ratingSum / c.ratingCount) * 10) / 10 : null,
      ratingCount: c.ratingCount,
    };
  });
}

export async function courseTrend(db: Db, courseId: string, days: number) {
  const rows = await db.courseDailyStat.findMany({
    where: { courseId, day: { gte: new Date(Date.now() - days * DAY_MS) } },
    orderBy: { day: 'asc' },
  });
  return rows.map((r) => ({
    day: isoDay(r.day),
    enrollments: r.enrollments,
    completions: r.completions,
    lessonsCompleted: r.lessonsCompleted,
    quizAttempts: r.quizAttempts,
    quizPassed: r.quizPassed,
    certificatesIssued: r.certificatesIssued,
  }));
}

export async function progressDistribution(
  db: Db,
  courseId: string,
  enrolled: number,
  lessonCount: number,
) {
  const rows = await db.lessonProgress.groupBy({
    by: ['userId'],
    where: { courseId, enrollment: { status: { not: 'DROPPED' } } },
    _count: { _all: true },
  });
  const buckets: Record<string, number> = {
    '0%': Math.max(0, enrolled - rows.length),
    '1-25%': 0,
    '26-50%': 0,
    '51-75%': 0,
    '76-99%': 0,
    '100%': 0,
  };
  for (const row of rows) {
    const p =
      lessonCount > 0 ? Math.min(100, Math.round((row._count._all * 100) / lessonCount)) : 0;
    const key =
      p >= 100
        ? '100%'
        : p > 75
          ? '76-99%'
          : p > 50
            ? '51-75%'
            : p > 25
              ? '26-50%'
              : p > 0
                ? '1-25%'
                : '0%';
    buckets[key] = (buckets[key] ?? 0) + 1;
  }
  return Object.entries(buckets).map(([range, learners]) => ({ range, learners }));
}

// Where do learners stop? Completions and time per lesson, in course order
export async function lessonFunnel(db: Db, courseId: string, enrolled: number) {
  const lessons = await outlineLessons(db, courseId);
  const done = await db.lessonProgress.groupBy({
    by: ['lessonId'],
    where: { courseId, enrollment: { status: { not: 'DROPPED' } } },
    _count: { _all: true },
  });
  const activity = await db.lessonActivity.groupBy({
    by: ['lessonId'],
    where: { courseId },
    _count: { _all: true },
    _sum: { timeSpentSeconds: true },
  });

  return lessons.map((lesson, index) => {
    const completions = done.find((d) => d.lessonId === lesson.id)?._count._all ?? 0;
    const seen = activity.find((a) => a.lessonId === lesson.id);
    const viewers = seen?._count._all ?? 0;
    return {
      lessonId: lesson.id,
      title: lesson.title,
      type: lesson.type,
      position: index + 1,
      completions,
      completionRate: pct(completions, enrolled),
      viewers,
      avgMinutes:
        viewers > 0 ? Math.round(((seen?._sum.timeSpentSeconds ?? 0) / viewers / 60) * 10) / 10 : 0,
    };
  });
}

type StoredResult = { questionId: string; correct: boolean };

// Per quiz and per question, from the most recent 2000 submitted attempts
export async function quizAnalytics(db: Db, courseId: string) {
  const quizzes = await db.quiz.findMany({
    where: { courseId },
    include: {
      lesson: { select: { title: true } },
      questions: {
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, prompt: true },
      },
    },
  });
  if (quizzes.length === 0) return [];

  const attempts = await db.quizAttempt.findMany({
    where: { quizId: { in: quizzes.map((q) => q.id) }, status: 'SUBMITTED' },
    orderBy: { id: 'desc' },
    take: 2000,
    select: {
      quizId: true,
      userId: true,
      attemptNumber: true,
      scorePercent: true,
      passed: true,
      results: true,
    },
  });

  return quizzes.map((quiz) => {
    const mine = attempts.filter((a) => a.quizId === quiz.id);
    const passers = mine.filter((a) => a.passed);

    // How many attempts each learner needed before their first pass
    const firstPass = new Map<string, number>();
    for (const a of passers) {
      const current = firstPass.get(a.userId);
      if (current === undefined || a.attemptNumber < current)
        firstPass.set(a.userId, a.attemptNumber);
    }
    const needed = [...firstPass.values()];

    const byQuestion = new Map<string, { right: number; total: number }>();
    for (const attempt of mine) {
      for (const result of (attempt.results ?? []) as unknown as StoredResult[]) {
        const entry = byQuestion.get(result.questionId) ?? { right: 0, total: 0 };
        entry.total += 1;
        if (result.correct) entry.right += 1;
        byQuestion.set(result.questionId, entry);
      }
    }

    return {
      quizId: quiz.id,
      lessonTitle: quiz.lesson.title,
      passingPercent: quiz.passingPercent,
      attempts: mine.length,
      learners: new Set(mine.map((a) => a.userId)).size,
      passRate: pct(passers.length, mine.length),
      avgScore:
        mine.length > 0
          ? Math.round(mine.reduce((sum, a) => sum + (a.scorePercent ?? 0), 0) / mine.length)
          : null,
      avgAttemptsToPass:
        needed.length > 0
          ? Math.round((needed.reduce((s, n) => s + n, 0) / needed.length) * 10) / 10
          : null,
      questions: quiz.questions.map((q) => {
        const stats = byQuestion.get(q.id);
        return {
          questionId: q.id,
          prompt: q.prompt,
          answered: stats?.total ?? 0,
          correctRate: pct(stats?.right ?? 0, stats?.total ?? 0),
        };
      }),
    };
  });
}

export type LearnerFilter = 'all' | 'in_progress' | 'completed' | 'at_risk' | 'dropped';

export async function learnersPage(
  db: Db,
  courseId: string,
  query: { limit: number; cursor?: string; filter: LearnerFilter },
) {
  const cutoff = new Date(Date.now() - AT_RISK_DAYS * DAY_MS);
  const filters: Record<LearnerFilter, Prisma.EnrollmentWhereInput> = {
    all: { status: { not: 'DROPPED' } },
    in_progress: { status: 'ACTIVE' },
    completed: { status: 'COMPLETED' },
    dropped: { status: 'DROPPED' },
    // Enrolled, unfinished, and no lesson activity for two weeks (or ever)
    at_risk: { status: 'ACTIVE', lessonActivity: { none: { lastViewedAt: { gte: cutoff } } } },
  };

  const rows = await db.enrollment.findMany({
    where: { courseId, ...filters[query.filter] },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
    include: {
      membership: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  const page = toPage(rows, query.limit);
  const userIds = page.items.map((r) => r.userId);

  const totalLessons = await db.lesson.count({ where: { courseId } });
  const progress = await db.lessonProgress.groupBy({
    by: ['userId'],
    where: { courseId, userId: { in: userIds } },
    _count: { _all: true },
  });
  const activity = await db.lessonActivity.groupBy({
    by: ['userId'],
    where: { courseId, userId: { in: userIds } },
    _max: { lastViewedAt: true },
    _sum: { timeSpentSeconds: true },
  });
  const quiz = await db.quizAttempt.groupBy({
    by: ['userId'],
    where: { courseId, userId: { in: userIds }, status: 'SUBMITTED' },
    _avg: { scorePercent: true },
  });
  const certificates = await db.certificate.findMany({
    where: { courseId, userId: { in: userIds }, status: 'ISSUED' },
    select: { userId: true },
  });
  const certified = new Set(certificates.map((c) => c.userId));

  return {
    items: page.items.map((r) => {
      const completed = progress.find((p) => p.userId === r.userId)?._count._all ?? 0;
      const seen = activity.find((a) => a.userId === r.userId);
      const avgScore = quiz.find((q) => q.userId === r.userId)?._avg.scorePercent;
      return {
        userId: r.userId,
        name: r.membership.user.name,
        email: r.membership.user.email,
        status: r.status,
        enrolledAt: r.enrolledAt.toISOString(),
        completedAt: isoDate(r.completedAt),
        lessonsCompleted: completed,
        totalLessons,
        progressPercent: Math.min(100, Math.round(pct(completed, totalLessons))),
        lastActiveAt: isoDate(seen?._max.lastViewedAt ?? null),
        minutesSpent: minutesOf(seen?._sum.timeSpentSeconds),
        avgQuizScore: avgScore === null || avgScore === undefined ? null : Math.round(avgScore),
        hasCertificate: certified.has(r.userId),
      };
    }),
    nextCursor: page.nextCursor,
  };
}

export async function learnerDetail(db: Db, courseId: string, userId: string) {
  const enrollment = await db.enrollment.findFirst({
    where: { courseId, userId },
    include: {
      membership: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  if (!enrollment) throw new NotFoundError('That person is not enrolled in this course');

  const lessons = await outlineLessons(db, courseId);
  const progress = await db.lessonProgress.findMany({ where: { courseId, userId } });
  const activity = await db.lessonActivity.findMany({ where: { courseId, userId } });
  const attempts = await db.quizAttempt.findMany({
    where: { courseId, userId, status: 'SUBMITTED' },
    orderBy: { submittedAt: 'desc' },
    include: { quiz: { select: { lesson: { select: { title: true } } } } },
  });

  const doneAt = new Map(progress.map((p) => [p.lessonId, p.completedAt]));
  const seen = new Map(activity.map((a) => [a.lessonId, a]));

  return {
    learner: enrollment.membership.user,
    status: enrollment.status,
    enrolledAt: enrollment.enrolledAt.toISOString(),
    completedAt: isoDate(enrollment.completedAt),
    lessons: lessons.map((l) => ({
      lessonId: l.id,
      title: l.title,
      type: l.type,
      completedAt: isoDate(doneAt.get(l.id) ?? null),
      minutesSpent: minutesOf(seen.get(l.id)?.timeSpentSeconds),
      lastViewedAt: isoDate(seen.get(l.id)?.lastViewedAt ?? null),
    })),
    quizAttempts: attempts.map((a) => ({
      quizTitle: a.quiz.lesson.title,
      attemptNumber: a.attemptNumber,
      scorePercent: a.scorePercent ?? 0,
      passed: a.passed ?? false,
      submittedAt: isoDate(a.submittedAt),
    })),
  };
}

// Organization

export async function orgTrend(db: Db, days: number) {
  const rows = await db.orgDailyStat.findMany({
    where: { day: { gte: new Date(Date.now() - days * DAY_MS) } },
    orderBy: { day: 'asc' },
  });
  return rows.map((r) => ({
    day: isoDay(r.day),
    enrollments: r.enrollments,
    completions: r.completions,
    lessonsCompleted: r.lessonsCompleted,
    quizAttempts: r.quizAttempts,
    quizPassed: r.quizPassed,
    certificatesIssued: r.certificatesIssued,
    activeLearners: r.activeLearners,
    activeSeconds: r.activeSeconds,
  }));
}

export async function orgCourseStats(db: Db) {
  const courses = await db.course.findMany({ select: { id: true }, take: 200 });
  return courseStats(
    db,
    courses.map((c) => c.id),
  );
}

export async function orgOverview(db: Db, orgId: string, days: number) {
  const learners = await db.membership.count({ where: { orgId, role: 'LEARNER' } });
  const courses = await db.course.count({ where: { status: 'PUBLISHED' } });
  const enrollments = await db.enrollment.count({ where: { status: { not: 'DROPPED' } } });
  const completions = await db.enrollment.count({ where: { status: 'COMPLETED' } });
  const certificatesIssued = await db.certificate.count({ where: { status: 'ISSUED' } });
  const quizAttempts = await db.quizAttempt.count({ where: { status: 'SUBMITTED' } });
  const quizPassed = await db.quizAttempt.count({ where: { status: 'SUBMITTED', passed: true } });

  const [active] = await db.$queryRaw<{ d7: number; d30: number }[]>`
    SELECT count(DISTINCT user_id) FILTER (WHERE day >= CURRENT_DATE - 6)::int AS d7,
           count(DISTINCT user_id)::int AS d30
    FROM learning_days
    WHERE active_seconds > 0 AND day >= CURRENT_DATE - 29`;

  // Learners with an unfinished course, by how recently they did anything
  const [buckets] = await db.$queryRaw<{ d7: number; d30: number; older: number; never: number }[]>`
    WITH latest AS (
      SELECT e.user_id, max(a.last_viewed_at) AS last_at
      FROM enrollments e
      LEFT JOIN lesson_activity a
        ON a.org_id = e.org_id AND a.course_id = e.course_id AND a.user_id = e.user_id
      WHERE e.status = 'ACTIVE'
      GROUP BY e.user_id
    )
    SELECT
      count(*) FILTER (WHERE last_at >= (now() AT TIME ZONE 'UTC') - interval '7 days')::int AS d7,
      count(*) FILTER (WHERE last_at < (now() AT TIME ZONE 'UTC') - interval '7 days'
                         AND last_at >= (now() AT TIME ZONE 'UTC') - interval '30 days')::int AS d30,
      count(*) FILTER (WHERE last_at < (now() AT TIME ZONE 'UTC') - interval '30 days')::int AS older,
      count(*) FILTER (WHERE last_at IS NULL)::int AS never
    FROM latest`;

  const top = await db.enrollment.groupBy({
    by: ['courseId'],
    where: { status: { not: 'DROPPED' } },
    _count: { _all: true },
    orderBy: { _count: { courseId: 'desc' } },
    take: 5,
  });
  const topStats = await courseStats(
    db,
    top.map((t) => t.courseId),
  );

  const b = buckets ?? { d7: 0, d30: 0, older: 0, never: 0 };
  return {
    totals: {
      learners,
      courses,
      enrollments,
      completions,
      completionRate: pct(completions, enrollments),
      certificatesIssued,
      quizAttempts,
      quizPassRate: pct(quizPassed, quizAttempts),
    },
    engagement: {
      enrolledLearners: b.d7 + b.d30 + b.older + b.never,
      activeLast7Days: active?.d7 ?? 0,
      activeLast30Days: active?.d30 ?? 0,
      enrolledBuckets: { active7: b.d7, active30: b.d30, older: b.older, never: b.never },
    },
    trend: await orgTrend(db, days),
    topCourses: topStats.sort((a, c) => c.enrolled - a.enrolled),
  };
}

// Groups and departments

export async function groupSummary(db: Db, groupId: string) {
  const group = await db.group.findUnique({
    where: { id: groupId },
    select: { id: true, name: true, kind: true },
  });
  if (!group) throw new NotFoundError('Group not found');

  const memberCount = await db.groupMember.count({ where: { groupId } });
  const inGroup = {
    membership: { groupMemberships: { some: { groupId } } },
  } satisfies Prisma.EnrollmentWhereInput;

  const byStatus = await db.enrollment.groupBy({
    by: ['status'],
    where: inGroup,
    _count: { _all: true },
  });
  const count = (status: string) => byStatus.find((s) => s.status === status)?._count._all ?? 0;
  const lessonsCompleted = await db.lessonProgress.count({ where: { enrollment: inGroup } });

  const [activity] = await db.$queryRaw<{ learners: number; seconds: number }[]>`
    SELECT count(DISTINCT l.user_id)::int AS learners,
           coalesce(sum(l.active_seconds), 0)::int AS seconds
    FROM learning_days l
    JOIN group_members g ON g.org_id = l.org_id AND g.user_id = l.user_id
    WHERE g.group_id = ${groupId}::uuid AND l.active_seconds > 0 AND l.day >= CURRENT_DATE - 29`;
  const [certificates] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
    FROM certificates c
    JOIN group_members g ON g.org_id = c.org_id AND g.user_id = c.user_id
    WHERE g.group_id = ${groupId}::uuid AND c.status = 'ISSUED'`;

  const enrolled = count('ACTIVE') + count('COMPLETED');
  return {
    group,
    memberCount,
    enrollments: {
      active: count('ACTIVE'),
      completed: count('COMPLETED'),
      dropped: count('DROPPED'),
    },
    completionRate: pct(count('COMPLETED'), enrolled),
    lessonsCompleted,
    activeLearners30d: activity?.learners ?? 0,
    minutes30d: minutesOf(activity?.seconds),
    certificatesIssued: certificates?.n ?? 0,
  };
}

export async function groupMembersPage(
  db: Db,
  groupId: string,
  query: { limit: number; cursor?: string },
) {
  const rows = await db.groupMember.findMany({
    where: { groupId, ...(query.cursor && { userId: { gt: query.cursor } }) },
    orderBy: { userId: 'asc' },
    take: query.limit + 1,
    include: {
      membership: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const userIds = page.map((r) => r.userId);

  const enrollments = await db.enrollment.groupBy({
    by: ['userId', 'status'],
    where: { userId: { in: userIds } },
    _count: { _all: true },
  });
  const lessons = await db.lessonProgress.groupBy({
    by: ['userId'],
    where: { userId: { in: userIds } },
    _count: { _all: true },
  });
  const recent = await db.learningDay.groupBy({
    by: ['userId'],
    where: { userId: { in: userIds }, day: { gte: new Date(Date.now() - 30 * DAY_MS) } },
    _sum: { activeSeconds: true },
  });
  const last = await db.learningDay.groupBy({
    by: ['userId'],
    where: { userId: { in: userIds }, activeSeconds: { gt: 0 } },
    _max: { day: true },
  });

  const count = (userId: string, status: string) =>
    enrollments.find((e) => e.userId === userId && e.status === status)?._count._all ?? 0;

  return {
    items: page.map((r) => ({
      userId: r.userId,
      name: r.membership.user.name,
      email: r.membership.user.email,
      activeCourses: count(r.userId, 'ACTIVE'),
      completedCourses: count(r.userId, 'COMPLETED'),
      lessonsCompleted: lessons.find((l) => l.userId === r.userId)?._count._all ?? 0,
      minutes30d: minutesOf(recent.find((s) => s.userId === r.userId)?._sum.activeSeconds),
      lastActiveDay:
        last
          .find((l) => l.userId === r.userId)
          ?._max.day?.toISOString()
          .slice(0, 10) ?? null,
    })),
    nextCursor: hasMore ? (page.at(-1)?.userId ?? null) : null,
  };
}

// A learner's own quiz history

export async function myQuizPerformance(db: Db, userId: string) {
  const attempts = await db.quizAttempt.findMany({
    where: { userId, status: 'SUBMITTED' },
    orderBy: { id: 'desc' },
    take: 500,
    select: {
      quizId: true,
      courseId: true,
      attemptNumber: true,
      scorePercent: true,
      passed: true,
      submittedAt: true,
      quiz: { select: { passingPercent: true, lesson: { select: { title: true } } } },
    },
  });
  const courses = await db.course.findMany({
    where: { id: { in: [...new Set(attempts.map((a) => a.courseId))] } },
    select: { id: true, title: true },
  });
  const courseTitle = new Map(courses.map((c) => [c.id, c.title]));

  const byQuiz = new Map<string, typeof attempts>();
  for (const attempt of attempts)
    byQuiz.set(attempt.quizId, [...(byQuiz.get(attempt.quizId) ?? []), attempt]);

  return [...byQuiz.entries()].map(([quizId, list]) => {
    const first = list[0];
    return {
      quizId,
      quizTitle: first?.quiz.lesson.title ?? '',
      courseTitle: courseTitle.get(first?.courseId ?? '') ?? '',
      passingPercent: first?.quiz.passingPercent ?? 0,
      attempts: list.length,
      bestScore: Math.max(...list.map((a) => a.scorePercent ?? 0)),
      latestScore: first?.scorePercent ?? 0,
      passed: list.some((a) => a.passed),
      history: list
        .slice()
        .reverse()
        .map((a) => ({
          attemptNumber: a.attemptNumber,
          scorePercent: a.scorePercent ?? 0,
          passed: a.passed ?? false,
          submittedAt: isoDate(a.submittedAt),
        })),
    };
  });
}
