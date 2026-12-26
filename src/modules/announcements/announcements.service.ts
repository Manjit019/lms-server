import type { OrgRole, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { roleRank } from '../../shared/auth/permissions.js';
import { withTenant, type Db } from '../../shared/db/tenant.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import { toPage } from '../../shared/pagination.js';
import { requireVisibleCourse } from '../courses/courses.access.js';
import { recordEvent } from '../events/events.js';

type Ctx = { orgId: string; role: OrgRole; userId: string };

// What a person is allowed to see: published, not expired, and addressed to them
// (everyone, a course they're enrolled in, or a group they belong to)
const visibleTo = (userId: string, now: Date): Prisma.AnnouncementWhereInput => ({
  publishedAt: { not: null },
  AND: [
    { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    {
      OR: [
        { audience: 'ALL' },
        {
          courses: {
            some: {
              course: { enrollments: { some: { userId, status: { not: 'DROPPED' } } } },
            },
          },
        },
        { groups: { some: { group: { members: { some: { userId } } } } } },
      ],
    },
  ],
});

const includeFor = (userId: string) =>
  ({
    author: { select: { id: true, name: true } },
    courses: { include: { course: { select: { id: true, title: true } } } },
    groups: { include: { group: { select: { id: true, name: true } } } },
    reads: { where: { userId }, select: { userId: true } },
  }) satisfies Prisma.AnnouncementInclude;

type AnnouncementRow = Prisma.AnnouncementGetPayload<{ include: ReturnType<typeof includeFor> }>;

const toView = (a: AnnouncementRow) => ({
  id: a.id,
  title: a.title,
  body: a.body,
  urgent: a.urgent,
  pinned: a.pinned,
  publishedAt: a.publishedAt?.toISOString() ?? null,
  expiresAt: a.expiresAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
  author: a.author,
  audience: {
    type: a.audience,
    courses: a.courses.map((c) => c.course),
    groups: a.groups.map((g) => g.group),
  },
  read: a.reads.length > 0,
});

const isAdmin = (role: OrgRole) => roleRank[role] >= roleRank.ADMIN;

export function createAnnouncementsService(prisma: PrismaClient) {
  const run = <T>(ctx: Ctx, fn: (db: Db) => Promise<T>) => withTenant(prisma, ctx.orgId, fn);

  async function load(db: Db, ctx: Ctx, announcementId: string) {
    const row = await db.announcement.findUnique({
      where: { id: announcementId },
      include: includeFor(ctx.userId),
    });
    if (!row) throw new NotFoundError('Announcement not found');
    return row;
  }

  // Authors can change their own announcements; admins can change anyone's
  function requireOwnerOrAdmin(ctx: Ctx, authorId: string | null) {
    if (!isAdmin(ctx.role) && authorId !== ctx.userId) {
      throw new ForbiddenError('You can only change your own announcements');
    }
  }

  // Admins address anyone. Instructors may only address courses they teach.
  async function assertMayTarget(db: Db, ctx: Ctx, courseIds: string[], groupIds: string[]) {
    if (!isAdmin(ctx.role)) {
      if (courseIds.length === 0 || groupIds.length > 0) {
        throw new ForbiddenError('Instructors can only announce to their own courses');
      }
      const taught = await db.courseInstructor.count({
        where: { userId: ctx.userId, courseId: { in: courseIds } },
      });
      if (taught !== courseIds.length) {
        throw new ForbiddenError('You can only announce to courses you teach');
      }
    }
    if (
      courseIds.length > 0 &&
      (await db.course.count({ where: { id: { in: courseIds } } })) !== courseIds.length
    ) {
      throw new NotFoundError('Course not found');
    }
    if (
      groupIds.length > 0 &&
      (await db.group.count({ where: { id: { in: groupIds } } })) !== groupIds.length
    ) {
      throw new NotFoundError('Group not found');
    }
  }

  async function replaceTargets(
    db: Db,
    ctx: Ctx,
    announcementId: string,
    courseIds: string[],
    groupIds: string[],
  ) {
    await db.announcementCourse.deleteMany({ where: { announcementId } });
    await db.announcementGroup.deleteMany({ where: { announcementId } });
    if (courseIds.length > 0) {
      await db.announcementCourse.createMany({
        data: courseIds.map((courseId) => ({ orgId: ctx.orgId, announcementId, courseId })),
      });
    }
    if (groupIds.length > 0) {
      await db.announcementGroup.createMany({
        data: groupIds.map((groupId) => ({ orgId: ctx.orgId, announcementId, groupId })),
      });
    }
  }

  // Only the first publish emits the event, so a repeated request can't notify twice
  async function publishInTx(db: Db, ctx: Ctx, announcementId: string, urgent: boolean) {
    const { count } = await db.announcement.updateMany({
      where: { id: announcementId, publishedAt: null },
      data: { publishedAt: new Date() },
    });
    if (count === 1) {
      await recordEvent(db, 'announcement.published', {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        payload: { announcementId, urgent },
      });
    }
  }

  const futureOrFail = (value: string | null | undefined) => {
    if (value && new Date(value).getTime() <= Date.now()) {
      throw new BadRequestError('The expiry time must be in the future');
    }
    return value ? new Date(value) : null;
  };

  return {
    create(
      ctx: Ctx,
      input: {
        title: string;
        body: string;
        urgent?: boolean;
        pinned?: boolean;
        expiresAt?: string;
        courseIds?: string[];
        groupIds?: string[];
        publish?: boolean;
      },
    ) {
      const courseIds = [...new Set(input.courseIds ?? [])];
      const groupIds = [...new Set(input.groupIds ?? [])];
      return run(ctx, async (db) => {
        await assertMayTarget(db, ctx, courseIds, groupIds);
        const expiresAt = futureOrFail(input.expiresAt);

        const created = await db.announcement.create({
          data: {
            orgId: ctx.orgId,
            authorId: ctx.userId,
            title: input.title,
            body: input.body,
            urgent: input.urgent ?? false,
            pinned: input.pinned ?? false,
            expiresAt,
            audience: courseIds.length + groupIds.length > 0 ? 'TARGETED' : 'ALL',
          },
        });
        await replaceTargets(db, ctx, created.id, courseIds, groupIds);
        if (input.publish) await publishInTx(db, ctx, created.id, created.urgent);
        return toView(await load(db, ctx, created.id));
      });
    },

    update(
      ctx: Ctx,
      announcementId: string,
      input: {
        title?: string;
        body?: string;
        urgent?: boolean;
        pinned?: boolean;
        expiresAt?: string | null;
        courseIds?: string[];
        groupIds?: string[];
      },
    ) {
      return run(ctx, async (db) => {
        const existing = await load(db, ctx, announcementId);
        requireOwnerOrAdmin(ctx, existing.authorId);

        const data: Prisma.AnnouncementUpdateInput = {};
        if (input.title !== undefined) data.title = input.title;
        if (input.body !== undefined) data.body = input.body;
        if (input.urgent !== undefined) data.urgent = input.urgent;
        if (input.pinned !== undefined) data.pinned = input.pinned;
        if (input.expiresAt !== undefined) data.expiresAt = futureOrFail(input.expiresAt);

        if (input.courseIds !== undefined || input.groupIds !== undefined) {
          if (existing.publishedAt) {
            throw new BadRequestError('The audience of a published announcement cannot change');
          }
          const courseIds = [
            ...new Set(input.courseIds ?? existing.courses.map((c) => c.courseId)),
          ];
          const groupIds = [...new Set(input.groupIds ?? existing.groups.map((g) => g.groupId))];
          await assertMayTarget(db, ctx, courseIds, groupIds);
          await replaceTargets(db, ctx, announcementId, courseIds, groupIds);
          data.audience = courseIds.length + groupIds.length > 0 ? 'TARGETED' : 'ALL';
        }

        await db.announcement.update({ where: { id: announcementId }, data });
        return toView(await load(db, ctx, announcementId));
      });
    },

    publish(ctx: Ctx, announcementId: string) {
      return run(ctx, async (db) => {
        const existing = await load(db, ctx, announcementId);
        requireOwnerOrAdmin(ctx, existing.authorId);
        await publishInTx(db, ctx, announcementId, existing.urgent);
        return toView(await load(db, ctx, announcementId));
      });
    },

    remove(ctx: Ctx, announcementId: string) {
      return run(ctx, async (db) => {
        const existing = await load(db, ctx, announcementId);
        requireOwnerOrAdmin(ctx, existing.authorId);
        await db.announcement.delete({ where: { id: announcementId } });
      });
    },

    // A person's feed: pinned announcements (first page only) and the rest, newest first
    feed(ctx: Ctx, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const visible = visibleTo(ctx.userId, new Date());
        const include = includeFor(ctx.userId);

        const pinned = query.cursor
          ? []
          : await db.announcement.findMany({
              where: { AND: [visible, { pinned: true }] },
              orderBy: { publishedAt: 'desc' },
              take: 5,
              include,
            });
        const rows = await db.announcement.findMany({
          where: { AND: [visible, { pinned: false }] },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include,
        });
        const page = toPage(rows, query.limit);
        return {
          pinned: pinned.map(toView),
          items: page.items.map(toView),
          nextCursor: page.nextCursor,
        };
      });
    },

    unreadCount(ctx: Ctx) {
      return run(ctx, async (db) => ({
        count: await db.announcement.count({
          where: {
            AND: [visibleTo(ctx.userId, new Date()), { reads: { none: { userId: ctx.userId } } }],
          },
        }),
      }));
    },

    get(ctx: Ctx, announcementId: string) {
      return run(ctx, async (db) => {
        const row = await db.announcement.findFirst({
          where: { AND: [{ id: announcementId }, visibleTo(ctx.userId, new Date())] },
          include: includeFor(ctx.userId),
        });
        if (!row) throw new NotFoundError('Announcement not found');
        return toView(row);
      });
    },

    markRead(ctx: Ctx, announcementId: string) {
      return run(ctx, async (db) => {
        const visible = await db.announcement.findFirst({
          where: { AND: [{ id: announcementId }, visibleTo(ctx.userId, new Date())] },
          select: { id: true },
        });
        if (!visible) throw new NotFoundError('Announcement not found');
        await db.announcementRead.upsert({
          where: { announcementId_userId: { announcementId, userId: ctx.userId } },
          create: { orgId: ctx.orgId, announcementId, userId: ctx.userId },
          update: {},
        });
      });
    },

    // Everything an author or admin can manage, drafts included
    manage(ctx: Ctx, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        const rows = await db.announcement.findMany({
          where: isAdmin(ctx.role) ? {} : { authorId: ctx.userId },
          orderBy: { id: 'desc' },
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: includeFor(ctx.userId),
        });
        const page = toPage(rows, query.limit);
        return { items: page.items.map(toView), nextCursor: page.nextCursor };
      });
    },

    // Announcements addressed to a course that the caller is allowed to see
    forCourse(ctx: Ctx, courseId: string, query: { limit: number; cursor?: string }) {
      return run(ctx, async (db) => {
        await requireVisibleCourse(db, ctx, courseId);
        const rows = await db.announcement.findMany({
          where: {
            AND: [visibleTo(ctx.userId, new Date()), { courses: { some: { courseId } } }],
          },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
          include: includeFor(ctx.userId),
        });
        const page = toPage(rows, query.limit);
        return { items: page.items.map(toView), nextCursor: page.nextCursor };
      });
    },
  };
}
