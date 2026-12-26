import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

export type EventMap = {
  'enrollment.created': { courseId: string; userId: string; enrolledBy: string };
  'lesson.completed': {
    courseId: string;
    lessonId: string;
    userId: string;
    via: 'manual' | 'quiz';
  };
  'course.completed': { courseId: string; userId: string };
  'quiz.attempt_submitted': {
    courseId: string;
    lessonId: string;
    userId: string;
    attemptNumber: number;
    scorePercent: number;
    passed: boolean;
    timedOut: boolean;
  };
  'account.password_changed': { userId: string };
  'account.email_changed': { userId: string; oldEmail: string; newEmail: string };
  'goal.course_reminder': { courseId: string; userId: string; dueDate: string };
  'announcement.published': { announcementId: string; urgent: boolean };
};

type EventDb = Pick<PrismaClient, 'domainEvent'>;

export function recordEvent<T extends keyof EventMap>(
  db: EventDb,
  type: T,
  input: { orgId?: string | null; actorId?: string | null; payload: EventMap[T] },
) {
  return db.domainEvent.create({
    data: {
      type,
      orgId: input.orgId ?? null,
      actorId: input.actorId ?? null,
      payload: input.payload as unknown as Prisma.InputJsonValue,
    },
  });
}
