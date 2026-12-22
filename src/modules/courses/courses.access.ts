import type { OrgRole } from '../../generated/prisma/enums.js';
import { hasPermission } from '../../shared/auth/permissions.js';
import type { Db } from '../../shared/db/tenant.js';
import { AppError, NotFoundError } from '../../shared/errors/app-error.js';
import { coursesRepository } from './courses.repository.js';

export async function requireVisibleCourse(db: Db, ctx: { role: OrgRole }, courseId: string) {
  const course = await coursesRepository.findById(db, courseId);
  if (!course || (course.status !== 'PUBLISHED' && !hasPermission(ctx.role, 'courses:write'))) {
    throw new NotFoundError('Course not found');
  }
}

// Learning content (lesson bodies, attachments) is for staff and enrolled learners
export async function requireContentAccess(
  db: Db,
  ctx: { role: OrgRole; userId: string },
  courseId: string,
) {
  await requireVisibleCourse(db, ctx, courseId);
  if (hasPermission(ctx.role, 'courses:write')) return; //staff can always previes

  const enrollment = await db.enrollment.findFirst({
    where: { courseId, userId: ctx.userId, status: { in: ['ACTIVE', 'COMPLETED'] } },
  });
  if (!enrollment) {
    throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to access its content');
  }
}
