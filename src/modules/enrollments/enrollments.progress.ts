import type { Enrollment } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db/tenant.js';
import { recordEvent } from '../events/events.js';
import { enrollmentsRepository as repo } from './enrollments.repository.js';

export const progressOf = (done: number, total: number) => ({
  completedLessons: done,
  totalLessons: total,
  percent: total > 0 ? Math.round((done * 100) / total) : 0,
});

export async function syncEnrollmentStatus(db: Db, enrollment: Enrollment) {
  const total = await repo.countLessons(db, enrollment.courseId);
  const completedLessonIds = await repo.completedLessonIds(
    db,
    enrollment.courseId,
    enrollment.userId,
  );
  const complete = total > 0 && completedLessonIds.length === total;

  let current = enrollment;
  if (complete && enrollment.status !== 'COMPLETED') {
    current = await repo.update(db, enrollment.id, {
      status: 'COMPLETED',
      completedAt: new Date(),
    });
    await recordEvent(db, 'course.completed', {
      orgId: enrollment.orgId,
      actorId: enrollment.userId,
      payload: { courseId: enrollment.courseId, userId: enrollment.userId },
    });
  } else if (!complete && enrollment.status === 'COMPLETED') {
    current = await repo.update(db, enrollment.id, {
      status: 'ACTIVE',
      completedAt: null,
    });
  }
  return {
    enrollment: current,
    completedLessonIds,
    progress: progressOf(completedLessonIds.length, total),
  };
}

export async function completeLesson(db: Db, enrollment: Enrollment, lessonId: string) {
  await repo.markComplete(db, {
    orgId: enrollment.orgId,
    courseId: enrollment.courseId,
    lessonId,
    userId: enrollment.userId,
  });
  await recordEvent(db, 'lesson.completed', {
    orgId: enrollment.orgId,
    actorId: enrollment.userId,
    payload: {
      courseId: enrollment.courseId,
      lessonId,
      userId: enrollment.userId,
      via: 'quiz',
    },
  });
  return syncEnrollmentStatus(db, enrollment);
}
