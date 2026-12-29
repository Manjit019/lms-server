import type { Db } from '../../shared/db/tenant.js';
import type { EventMap } from '../events/events.js';
import { BADGES } from '../gamification/badges.js';
import type { NotificationType } from './notification-types.js';

export type EventRow = {
  id: string;
  orgId: string | null;
  type: string;
  actorId: string | null;
  payload: unknown;
  occurredAt: Date;
};

export type Intent = {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  link?: string;
  orgId?: string | null;
  emailTo?: string;
  dedupeKey: string;
};

type Handler = (db: Db, event: EventRow) => Promise<Intent[]>;

const payloadOf = <T extends keyof EventMap>(event: EventRow) => event.payload as EventMap[T];
const dedupe = (event: EventRow, type: NotificationType, userId: string) =>
  `${event.id}:${type}:${userId}`;
const coursePath = (orgId: string | null, courseId: string) => `/orgs/${orgId}/courses/${courseId}`;

const discussionLink = (orgId: string | null, courseId: string, threadId: string, postId: string) =>
  `/orgs/${orgId}/courses/${courseId}/discussions/${threadId}#post-${postId}`;

const REASON_TEXT: Record<string, string> = {
  SPAM: 'spam',
  HARASSMENT: 'harassment',
  INAPPROPRIATE: 'inappropriate content',
  OFF_TOPIC: 'off topic',
  OTHER: 'another reason',
};

async function postContext(db: Db, postId: string) {
  const post = await db.post.findUnique({
    where: { id: postId },
    include: {
      author: { select: { name: true } },
      thread: { select: { title: true, kind: true } },
    },
  });
  if (!post || post.deletedAt || post.status === 'HIDDEN') return null;
  return {
    who: post.author?.name ?? 'Someone',
    where: post.thread.kind === 'LESSON' ? 'a lesson discussion' : `"${post.thread.title}"`,
    snippet: post.body.replace(/\s+/g, ' ').trim().slice(0, 160),
    threadTitle: post.thread.title,
  };
}

async function liveNotices(
  db: Db,
  event: EventRow,
  type: 'live.starting' | 'live.cancelled',
  text: (title: string) => { title: string; body: string },
) {
  const p = payloadOf<'live.starting'>(event);
  const session = await db.liveSession.findUnique({ where: { id: p.sessionId } });
  if (!session) return [];
  const learners = await db.enrollment.findMany({
    where: { courseId: session.courseId, status: { in: ['ACTIVE', 'COMPLETED'] } },
    select: { userId: true },
    take: 5000,
  });
  const { title, body } = text(session.title);
  return learners.map((l) => ({
    userId: l.userId,
    type,
    title,
    body,
    link: `/orgs/${event.orgId}/live/${session.id}`,
    orgId: event.orgId,
    dedupeKey: dedupe(event, type, l.userId),
  }));
}

const securityNotice =
  (type: NotificationType, title: string, body: string): Handler =>
  async (_db, event) => {
    const { userId } = event.payload as { userId: string };
    return [{ userId, type, title, body, dedupeKey: dedupe(event, type, userId) }];
  };

export const EVENT_HANDLERS: Record<string, Handler> = {
  'enrollment.created': async (db, event) => {
    const p = payloadOf<'enrollment.created'>(event);
    const course = await db.course.findUnique({
      where: { id: p.courseId },
      select: { title: true, createdById: true },
    });

    if (!course) return [];

    const intents: Intent[] = [];

    if (p.enrolledBy !== p.userId) {
      intents.push({
        userId: p.userId,
        type: 'enrollment.assigned',
        title: `You were enrolled in "${course.title}"`,
        body: 'Open the course to start learning.',
        link: coursePath(event.orgId, p.courseId),
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'enrollment.assigned', p.userId),
      });
    }

    const creator = course.createdById;
    if (creator && creator !== p.userId && creator !== p.enrolledBy) {
      const learner = await db.user.findUnique({ where: { id: p.userId }, select: { name: true } });
      intents.push({
        userId: creator,
        type: 'course.new_enrollment',
        title: `New enrollment in "${course.title}"`,
        body: `${learner?.name ?? 'A learner'} enrolled in your course.`,
        link: coursePath(event.orgId, p.courseId),
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'course.new_enrollment', creator),
      });
    }
    return intents;
  },

  'course.completed': async (db, event) => {
    const p = payloadOf<'course.completed'>(event);
    const course = await db.course.findUnique({
      where: { id: p.courseId },
      select: { title: true },
    });
    if (!course) return [];
    return [
      {
        userId: p.userId,
        type: 'course.completed',
        title: `You completed "${course.title}"`,
        body: 'Congratulations on finishing the course!',
        link: coursePath(event.orgId, p.courseId),
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'course.completed', p.userId),
      },
    ];
  },

  'account.password_changed': async (_db, event) => {
    const p = payloadOf<'account.password_changed'>(event);
    return [
      {
        userId: p.userId,
        type: 'account.password_changed',
        title: 'Your password was changed',
        body: 'If this was not you, reset your password right away and contact your administrator.',
        dedupeKey: dedupe(event, 'account.password_changed', p.userId),
      },
    ];
  },

  'account.email_changed': async (_db, event) => {
    const p = payloadOf<'account.email_changed'>(event);
    return [
      {
        userId: p.userId,
        type: 'account.email_changed',
        title: 'Your email address was changed',
        body: `The email address on your account is now ${p.newEmail}. If this was not you, contact support immediately.`,
        emailTo: p.oldEmail,
        dedupeKey: dedupe(event, 'account.email_changed', p.userId),
      },
    ];
  },

  'goal.course_reminder': async (db, event) => {
    const p = payloadOf<'goal.course_reminder'>(event);
    const course = await db.course.findUnique({
      where: { id: p.courseId },
      select: { title: true },
    });
    if (!course) return [];

    const total = await db.lesson.count({ where: { courseId: p.courseId } });
    const done = await db.lessonProgress.count({
      where: { courseId: p.courseId, userId: p.userId },
    });
    const remaining = total - done;
    if (remaining <= 0) return [];

    return [
      {
        userId: p.userId,
        type: 'goal.course_due',
        title: `Your goal for "${course.title}" is due ${p.dueDate}`,
        body: `${remaining} lesson${remaining === 1 ? '' : 's'} to go. You can still make it!`,
        link: coursePath(event.orgId, p.courseId),
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'goal.course_due', p.userId),
      },
    ];
  },

  'announcement.published': async (db, event) => {
    const p = payloadOf<'announcement.published'>(event);
    const announcement = await db.announcement.findUnique({
      where: { id: p.announcementId },
      include: {
        courses: { select: { courseId: true } },
        groups: { select: { groupId: true } },
      },
    });
    if (!announcement || !announcement.publishedAt) return [];

    const recipients = new Set<string>();
    if (announcement.audience === 'ALL') {
      const members = await db.membership.findMany({
        where: { orgId: announcement.orgId },
        select: { userId: true },
      });
      for (const m of members) recipients.add(m.userId);
    } else {
      const enrolled = await db.enrollment.findMany({
        where: {
          courseId: { in: announcement.courses.map((c) => c.courseId) },
          status: { not: 'DROPPED' },
        },
        select: { userId: true },
      });
      const grouped = await db.groupMember.findMany({
        where: { groupId: { in: announcement.groups.map((g) => g.groupId) } },
        select: { userId: true },
      });
      for (const row of [...enrolled, ...grouped]) recipients.add(row.userId);
    }
    if (announcement.authorId) recipients.delete(announcement.authorId);

    const type = p.urgent ? 'announcement.urgent' : 'announcement.new';
    const snippet = announcement.body.replace(/\s+/g, ' ').trim().slice(0, 160);
    return [...recipients].map((userId) => ({
      userId,
      type,
      title: announcement.title,
      body: snippet,
      link: `/orgs/${announcement.orgId}/announcements/${announcement.id}`,
      orgId: announcement.orgId,
      deliverInApp: true,
      emailStatus: p.urgent ? 'PENDING' : 'NONE',
      dedupeKey: dedupe(event, type, userId),
    }));
  },

  'post.created': async (db, event) => {
    const p = payloadOf<'post.created'>(event);
    const context = await postContext(db, p.postId);
    if (!context) return [];
    const link = discussionLink(event.orgId, p.courseId, p.threadId, p.postId);

    const byUser = new Map<string, Intent>();
    const add = (userId: string, type: NotificationType, title: string) => {
      if (userId === event.actorId || byUser.has(userId)) return;
      byUser.set(userId, {
        userId,
        type,
        title,
        body: context.snippet,
        link,
        orgId: event.orgId,
        dedupeKey: dedupe(event, type, userId),
      });
    };

    for (const userId of p.mentionedUserIds) {
      add(userId, 'discussion.mention', `${context.who} mentioned you in ${context.where}`);
    }
    if (p.repliedToUserId) {
      add(
        p.repliedToUserId,
        'discussion.reply',
        `${context.who} replied to you in ${context.where}`,
      );
    }
    if (p.isOpening && context.threadTitle) {
      const instructors = await db.courseInstructor.findMany({
        where: { courseId: p.courseId },
        select: { userId: true },
      });
      for (const { userId } of instructors) {
        add(
          userId,
          'discussion.new_thread',
          `${context.who} started a discussion: ${context.threadTitle}`,
        );
      }
    }
    return [...byUser.values()];
  },

  'post.mentions_added': async (db, event) => {
    const p = payloadOf<'post.mentions_added'>(event);
    const context = await postContext(db, p.postId);
    if (!context) return [];
    return p.mentionedUserIds
      .filter((userId) => userId !== event.actorId)
      .map((userId) => ({
        userId,
        type: 'discussion.mention' as const,
        title: `${context.who} mentioned you in ${context.where}`,
        body: context.snippet,
        link: discussionLink(event.orgId, p.courseId, p.threadId, p.postId),
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'discussion.mention', userId),
      }));
  },

  'post.reported': async (db, event) => {
    const p = payloadOf<'post.reported'>(event);
    const report = await db.contentReport.findUnique({ where: { id: p.reportId } });
    if (!report) return [];
    const instructors = await db.courseInstructor.findMany({
      where: { courseId: p.courseId },
      select: { userId: true },
    });
    return instructors
      .filter(({ userId }) => userId !== event.actorId)
      .map(({ userId }) => ({
        userId,
        type: 'discussion.report' as const,
        title: 'A post was reported',
        body: `Reason: ${REASON_TEXT[report.reason] ?? 'unspecified'}. Open the moderation queue to review it.`,
        link: `/orgs/${event.orgId}/courses/${p.courseId}/moderation`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'discussion.report', userId),
      }));
  },
  // Only the first unread message of a conversation notifies:
  'message.sent': async (db, event) => {
    const p = payloadOf<'message.sent'>(event);
    if (!p.firstUnread) return [];

    const message = await db.message.findUnique({
      where: { id: p.messageId },
      include: { sender: { select: { name: true } } },
    });
    if (!message || message.deletedAt) return [];

    return [
      {
        userId: p.recipientId,
        type: 'message.new' as const,
        title: `${message.sender?.name ?? 'Someone'} sent you a message`,
        body: message.body.replace(/\s+/g, ' ').trim().slice(0, 100),
        link: `/orgs/${event.orgId}/messages/${p.conversationId}`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'message.new', p.recipientId),
      },
    ];
  },

  'message.reported': async (db, event) => {
    const p = payloadOf<'message.reported'>(event);
    const report = await db.messageReport.findUnique({ where: { id: p.reportId } });
    if (!report) return [];

    const admins = await db.membership.findMany({
      where: { orgId: report.orgId, role: { in: ['ADMIN', 'OWNER'] } },
      select: { userId: true },
    });
    return admins
      .filter(({ userId }) => userId !== event.actorId)
      .map(({ userId }) => ({
        userId,
        type: 'message.report' as const,
        title: 'A direct message was reported',
        body: 'Open the message reports to review it.',
        link: `/orgs/${event.orgId}/moderation/messages`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'message.report', userId),
      }));
  },

  'certificate.issued': async (db, event) => {
    const p = payloadOf<'certificate.issued'>(event);
    const certificate = await db.certificate.findUnique({ where: { id: p.certificateId } });
    if (!certificate?.userId) return [];
    const snapshot = certificate.snapshot as { courseTitle?: string };
    return [
      {
        userId: certificate.userId,
        type: 'certificate.issued' as const,
        title: `Your certificate for "${snapshot.courseTitle ?? 'your course'}" is ready`,
        body: 'Download it, or share its verification link with anyone who needs proof.',
        link: `/orgs/${event.orgId}/certificates/${certificate.id}`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'certificate.issued', certificate.userId),
      },
    ];
  },

  'certificate.revoked': async (db, event) => {
    const p = payloadOf<'certificate.revoked'>(event);
    const certificate = await db.certificate.findUnique({ where: { id: p.certificateId } });
    if (!certificate?.userId) return [];
    const snapshot = certificate.snapshot as { courseTitle?: string };
    return [
      {
        userId: certificate.userId,
        type: 'certificate.revoked' as const,
        title: `Your certificate for "${snapshot.courseTitle ?? 'your course'}" was revoked`,
        body: 'Contact your instructor or administrator if you have questions.',
        link: `/orgs/${event.orgId}/certificates/${certificate.id}`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'certificate.revoked', certificate.userId),
      },
    ];
  },

  'export.ready': async (db, event) => {
    const p = payloadOf<'export.ready'>(event);
    const report = await db.reportExport.findUnique({ where: { id: p.exportId } });
    if (!report?.requestedById || report.status !== 'READY') return [];
    return [
      {
        userId: report.requestedById,
        type: 'export.ready' as const,
        title: 'Your report is ready',
        body: `${report.fileName ?? 'Your export'} can be downloaded for 7 days.`,
        link: `/orgs/${event.orgId}/analytics/exports`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'export.ready', report.requestedById),
      },
    ];
  },
  'badge.earned': async (_db, event) => {
    const p = payloadOf<'badge.earned'>(event);
    const badge = BADGES.find((b) => b.id === p.badgeId);
    if (!badge) return [];
    return [
      {
        userId: p.userId,
        type: 'badge.earned' as const,
        title: `Badge earned: ${badge.name}`,
        body: badge.description,
        link: `/orgs/${event.orgId}/achievements`,
        orgId: event.orgId,
        dedupeKey: dedupe(event, 'badge.earned', p.userId),
      },
    ];
  },

  'live.starting': async (db, event) =>
    liveNotices(db, event, 'live.starting', (title) => ({
      title: `${title} starts soon`,
      body: 'Your live class begins in about 15 minutes.',
    })),
  'live.cancelled': async (db, event) =>
    liveNotices(db, event, 'live.cancelled', (title) => ({
      title: `Cancelled: ${title}`,
      body: 'This live class has been cancelled.',
    })),

  'account.2fa_enabled': securityNotice(
    'account.2fa_enabled',
    'Two-factor authentication was turned on',
    'Your account now asks for a code when you sign in. Keep your recovery codes somewhere safe.',
  ),
  'account.2fa_disabled': securityNotice(
    'account.2fa_disabled',
    'Two-factor authentication was turned off',
    'If this was not you, reset your password and contact your administrator right away.',
  ),
  'account.locked': securityNotice(
    'account.locked',
    'Your account was temporarily locked',
    'There were too many failed sign-in attempts. If this was not you, consider changing your password.',
  ),
};
