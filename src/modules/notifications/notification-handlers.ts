import type { Db } from '../../shared/db/tenant.js';
import type { EventMap } from '../events/events.js';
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
};
