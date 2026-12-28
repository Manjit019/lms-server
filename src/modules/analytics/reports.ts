import type { Db } from '../../shared/db/tenant.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import { requireCourseStaff, type Ctx } from '../certificates/certificates.core.js';
import {
  courseStats,
  groupMembersPage,
  groupSummary,
  learnersPage,
  orgCourseStats,
} from './analytics.queries.js';

export type ReportKind = 'course_learners' | 'org_courses' | 'group_members';
export type ReportParams = { courseId?: string; groupId?: string };
export type ReportTable = {
  title: string;
  subtitle: string;
  columns: string[];
  rows: (string | number | null)[][];
  truncated: boolean;
};

export const MAX_CSV_ROWS = 50_000;
export const MAX_PDF_ROWS = 2_000;

const date = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
const PAGE = 500;

// Course reports: that course's instructors and administrators
export async function authorizeReport(db: Db, who: Ctx, kind: ReportKind, params: ReportParams) {
  if (kind === 'course_learners') {
    if (!params.courseId) throw new BadRequestError('courseId is required for this report');
    await requireCourseStaff(db, who, params.courseId);
    if (!(await db.course.findUnique({ where: { id: params.courseId }, select: { id: true } }))) {
      throw new NotFoundError('Course not found');
    }
    return;
  }
  if (roleRank[who.role] < roleRank.ADMIN) {
    throw new ForbiddenError('Only administrators can export this report');
  }
  if (kind === 'group_members') {
    if (!params.groupId) throw new BadRequestError('groupId is required for this report');
    if (!(await db.group.findUnique({ where: { id: params.groupId }, select: { id: true } }))) {
      throw new NotFoundError('Group not found');
    }
  }
}

export async function buildReport(
  db: Db,
  kind: ReportKind,
  params: ReportParams,
  maxRows: number,
): Promise<ReportTable> {
  const generated = `Generated ${new Date().toISOString().slice(0, 10)}`;

  if (kind === 'org_courses') {
    const stats = await orgCourseStats(db);
    return {
      title: 'Courses overview',
      subtitle: generated,
      truncated: false,
      columns: [
        'Course',
        'Status',
        'Enrolled',
        'Active',
        'Completed',
        'Completion %',
        'Avg progress %',
        'Avg quiz score',
        'Hours spent',
        'Rating',
        'Reviews',
      ],
      rows: stats.map((c) => [
        c.title,
        c.status,
        c.enrolled,
        c.active,
        c.completed,
        c.completionRate,
        c.avgProgress,
        c.avgQuizScore,
        Math.round(c.minutesSpent / 6) / 10,
        c.ratingAverage,
        c.ratingCount,
      ]),
    };
  }

  if (kind === 'course_learners') {
    const courseId = params.courseId ?? '';
    const [course] = await courseStats(db, [courseId]);
    const rows: ReportTable['rows'] = [];
    let cursor: string | undefined;
    let truncated = false;
    do {
      const page = await learnersPage(db, courseId, { limit: PAGE, cursor, filter: 'all' });
      for (const l of page.items) {
        rows.push([
          l.name,
          l.email,
          l.status,
          l.progressPercent,
          l.lessonsCompleted,
          date(l.lastActiveAt),
          l.minutesSpent,
          l.avgQuizScore,
          l.hasCertificate ? 'Yes' : 'No',
          date(l.enrolledAt),
          date(l.completedAt),
        ]);
      }
      cursor = page.nextCursor ?? undefined;
      if (rows.length >= maxRows && cursor) {
        truncated = true;
        break;
      }
    } while (cursor);
    return {
      title: `Learners: ${course?.title ?? 'Course'}`,
      subtitle: generated,
      truncated,
      columns: [
        'Name',
        'Email',
        'Status',
        'Progress %',
        'Lessons done',
        'Last active',
        'Minutes spent',
        'Avg quiz score',
        'Certificate',
        'Enrolled',
        'Completed',
      ],
      rows: rows.slice(0, maxRows),
    };
  }

  const groupId = params.groupId ?? '';
  const summary = await groupSummary(db, groupId);
  const rows: ReportTable['rows'] = [];
  let cursor: string | undefined;
  let truncated = false;
  do {
    const page = await groupMembersPage(db, groupId, { limit: PAGE, cursor });
    for (const m of page.items) {
      rows.push([
        m.name,
        m.email,
        m.activeCourses,
        m.completedCourses,
        m.lessonsCompleted,
        m.minutes30d,
        m.lastActiveDay ?? '',
      ]);
    }
    cursor = page.nextCursor ?? undefined;
    if (rows.length >= maxRows && cursor) {
      truncated = true;
      break;
    }
  } while (cursor);
  return {
    title: `${summary.group.name}: members`,
    subtitle: generated,
    truncated,
    columns: [
      'Name',
      'Email',
      'Active courses',
      'Completed courses',
      'Lessons done',
      'Minutes (30 days)',
      'Last active',
    ],
    rows: rows.slice(0, maxRows),
  };
}
