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

  'post.created': {
    postId: string;
    threadId: string;
    courseId: string;
    isOpening: boolean;
    repliedToUserId: string | null;
    mentionedUserIds: string[];
  };
  'post.mentions_added': {
    postId: string;
    threadId: string;
    courseId: string;
    mentionedUserIds: string[];
  };
  'post.reported': { postId: string; courseId: string; reportId: string };

  'message.sent': {
    conversationId: string;
    messageId: string;
    recipientId: string;
    firstUnread: boolean;
  };
  'message.reported': { reportId: string };
  'certificate.issued': { certificateId: string };
  'certificate.revoked': { certificateId: string };
  'export.ready': { exportId: string };
  'badge.earned': { userId: string; badgeId: string };

  'live.starting': { sessionId: string };
  'live.cancelled': { sessionId: string };

  'account.2fa_enabled': { userId: string };
  'account.2fa_disabled': { userId: string };
  'account.locked': { userId: string };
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
