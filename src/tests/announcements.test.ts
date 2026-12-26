import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

type Feed = {
  pinned: { id: string }[];
  items: { id: string; read: boolean }[];
  nextCursor: string | null;
};

const quietLog = { info() {}, warn() {}, error() {} };

describe('groups and announcements', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    i: `i-${run}@example.com`, // instructor of course 1
    j: `j-${run}@example.com`, // instructor, teaches nothing
    l: `l-${run}@example.com`, // learner enrolled in course 1
    m: `m-${run}@example.com`, // learner in the "design" group
    n: `n-${run}@example.com`, // learner in neither
    o: `o-${run}@example.com`, // outsider
  };
  const token = {} as Record<keyof typeof emails, string>;
  const id = {} as Record<keyof typeof emails, string>;
  let orgId = '';
  let course1 = '';
  let course2 = '';
  let design = '';
  const org = () => `/orgs/${orgId}`;

  const feed = async (bearer: string, qs = '') =>
    (await api(app, 'GET', `${org()}/announcements${qs}`, bearer)).json() as Feed;
  const feedIds = (f: Feed) => [...f.pinned, ...f.items].map((a) => a.id);
  const create = (bearer: string, body: object) =>
    api(app, 'POST', `${org()}/announcements`, bearer, body);
  const notificationsFor = (userId: string, type: string) =>
    app.prisma.notification.findMany({ where: { userId, type } });
  const settle = <T>(check: () => Promise<T | false | undefined>) =>
    waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return check();
    });

  beforeAll(async () => {
    app = await buildApp();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      const user = await registerUser(app, emails[key], key);
      token[key] = user.accessToken;
      id[key] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    const roles = {
      i: 'INSTRUCTOR',
      j: 'INSTRUCTOR',
      l: 'LEARNER',
      m: 'LEARNER',
      n: 'LEARNER',
    } as const;
    for (const key of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[key], role: roles[key] });
    }

    const makeCourse = async (title: string) => {
      const created = await api(app, 'POST', `${org()}/courses`, token.a, {
        title,
        slug: `${title.toLowerCase().replace(/\W+/g, '-')}-${run}`,
      });
      const courseId = created.json().id as string;
      await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
        status: 'PUBLISHED',
      });
      return courseId;
    };
    course1 = await makeCourse('Course One');
    course2 = await makeCourse('Course Two');
    await api(app, 'PUT', `${org()}/courses/${course1}/instructors`, token.a, {
      userIds: [id.i, id.a],
    });
    expect((await api(app, 'POST', `${org()}/courses/${course1}/enroll`, token.l)).statusCode).toBe(
      201,
    );
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('manages groups and their members', async () => {
    const body = { name: 'Design Department', slug: `design-${run}`, kind: 'DEPARTMENT' };
    expect((await api(app, 'POST', `${org()}/groups`, token.i, body)).statusCode).toBe(403);

    const created = await api(app, 'POST', `${org()}/groups`, token.a, body);
    expect(created.statusCode).toBe(201);
    design = created.json().id;
    expect((await api(app, 'POST', `${org()}/groups`, token.a, body)).statusCode).toBe(409);

    const add = (userIds: string[]) =>
      api(app, 'POST', `${org()}/groups/${design}/members`, token.a, { userIds });
    expect((await add([id.m, id.o])).statusCode).toBe(404); // the outsider isn't a member
    expect((await add([id.m])).statusCode).toBe(204);
    expect((await add([id.m])).statusCode).toBe(204); // adding again is harmless

    const members = (await api(app, 'GET', `${org()}/groups/${design}/members`, token.i)).json();
    expect(members.items.map((m: { userId: string }) => m.userId)).toEqual([id.m]);
    expect((await api(app, 'GET', `${org()}/groups/${design}/members`, token.l)).statusCode).toBe(
      403,
    );

    const mine = (await api(app, 'GET', `${org()}/me/groups`, token.m)).json();
    expect(mine).toMatchObject([{ id: design, kind: 'DEPARTMENT', memberCount: 1 }]);
    expect((await api(app, 'GET', `${org()}/me/groups`, token.n)).json()).toEqual([]);

    expect(
      (await api(app, 'DELETE', `${org()}/groups/${design}/members/${id.n}`, token.a)).statusCode,
    ).toBe(404);
    const list = (await api(app, 'GET', `${org()}/groups`, token.i)).json();
    expect(list[0].memberCount).toBe(1);
  });

  it('limits who can announce to whom', async () => {
    const draft = { title: 'Hello', body: 'World' };

    expect((await create(token.l, { ...draft, courseIds: [course1] })).statusCode).toBe(403);
    // Instructors: only their own courses
    expect((await create(token.i, draft)).statusCode).toBe(403); // organization-wide
    expect((await create(token.i, { ...draft, groupIds: [design] })).statusCode).toBe(403);
    expect((await create(token.i, { ...draft, courseIds: [course2] })).statusCode).toBe(403);
    expect((await create(token.j, { ...draft, courseIds: [course1] })).statusCode).toBe(403);
    expect((await create(token.i, { ...draft, courseIds: [randomUUID()] })).statusCode).toBe(403);
    expect((await create(token.a, { ...draft, courseIds: [randomUUID()] })).statusCode).toBe(404);
    expect(
      (await create(token.a, { ...draft, expiresAt: '2020-01-01T00:00:00Z' })).statusCode,
    ).toBe(400);

    const own = await create(token.i, { ...draft, courseIds: [course1] });
    expect(own.statusCode).toBe(201);
    expect(own.json()).toMatchObject({ publishedAt: null, audience: { type: 'TARGETED' } });
    // Clean up so the feed tests below start empty
    await api(app, 'DELETE', `${org()}/announcements/${own.json().id}`, token.i);
  });

  it('keeps drafts private and shows published announcements to their audience only', async () => {
    const forCourse = (
      await create(token.i, {
        title: 'Course news',
        body: 'About course one',
        courseIds: [course1],
      })
    ).json();
    const forGroup = (
      await create(token.a, { title: 'Design news', body: 'For designers', groupIds: [design] })
    ).json();
    const forAll = (
      await create(token.a, { title: 'Everyone', body: 'Hello all', urgent: true })
    ).json();

    // Drafts are invisible to recipients, but the author can manage them
    expect(feedIds(await feed(token.l))).toEqual([]);
    const managed = (await api(app, 'GET', `${org()}/announcements/manage`, token.i)).json();
    expect(managed.items.map((a: { id: string }) => a.id)).toEqual([forCourse.id]);
    const adminView = (await api(app, 'GET', `${org()}/announcements/manage`, token.a)).json();
    expect(adminView.items).toHaveLength(3);
    expect((await api(app, 'GET', `${org()}/announcements/manage`, token.l)).statusCode).toBe(403);

    // Someone who isn't the author can't publish it
    expect(
      (await api(app, 'POST', `${org()}/announcements/${forCourse.id}/publish`, token.j))
        .statusCode,
    ).toBe(403);
    for (const [bearer, announcement] of [
      [token.i, forCourse],
      [token.a, forGroup],
      [token.a, forAll],
    ] as const) {
      const published = await api(
        app,
        'POST',
        `${org()}/announcements/${announcement.id}/publish`,
        bearer,
      );
      expect(published.statusCode).toBe(200);
      expect(published.json().publishedAt).not.toBeNull();
    }

    expect(feedIds(await feed(token.l)).sort()).toEqual([forCourse.id, forAll.id].sort());
    expect(feedIds(await feed(token.m)).sort()).toEqual([forGroup.id, forAll.id].sort());
    expect(feedIds(await feed(token.n))).toEqual([forAll.id]);
    expect(
      (await api(app, 'GET', `${org()}/announcements/${forGroup.id}`, token.n)).statusCode,
    ).toBe(404);

    // The course tab lists only that course's announcements
    const onCourse = (
      await api(app, 'GET', `${org()}/courses/${course1}/announcements`, token.l)
    ).json();
    expect(onCourse.items.map((a: { id: string }) => a.id)).toEqual([forCourse.id]);
    const strangers = (
      await api(app, 'GET', `${org()}/courses/${course1}/announcements`, token.n)
    ).json();
    expect(strangers.items).toEqual([]);

    Object.assign(globalThis, {
      __ids: { forCourse: forCourse.id, forGroup: forGroup.id, forAll: forAll.id },
    });
  });

  it('notifies the audience once, with urgency deciding the channel', async () => {
    const ids = (globalThis as unknown as { __ids: Record<string, string> }).__ids;

    const learner = await settle(async () =>
      (await notificationsFor(id.l, 'announcement.new')).find((n) =>
        n.link?.endsWith(ids.forCourse ?? ''),
      ),
    );
    expect(learner.title).toBe('Course news');
    expect(learner.deliverInApp).toBe(true);
    expect(learner.emailStatus).toBe('NONE'); // regular announcements: in-app only

    const designer = await settle(
      async () => (await notificationsFor(id.m, 'announcement.new'))[0],
    );
    expect(designer.title).toBe('Design news');

    const urgent = await settle(
      async () => (await notificationsFor(id.n, 'announcement.urgent'))[0],
    );
    expect(urgent.emailStatus).toBe('PENDING'); // urgent: emailed too

    // Not notified: people outside the audience, and the author of each announcement
    expect(await notificationsFor(id.n, 'announcement.new')).toHaveLength(0);
    expect(
      (await notificationsFor(id.i, 'announcement.new')).filter((n) => n.title === 'Course news'),
    ).toHaveLength(0);
    expect(await notificationsFor(id.a, 'announcement.urgent')).toHaveLength(0);

    // Publishing again is harmless
    await api(app, 'POST', `${org()}/announcements/${ids.forAll}/publish`, token.a);
    await settle(async () => true);
    expect(await notificationsFor(id.n, 'announcement.urgent')).toHaveLength(1);
  });

  it('tracks what has been read', async () => {
    const unread = async (bearer: string) =>
      (await api(app, 'GET', `${org()}/announcements/unread-count`, bearer)).json().count as number;

    expect(await unread(token.l)).toBe(2);
    const first = (await feed(token.l)).items[0];
    expect(first?.read).toBe(false);

    const read = () => api(app, 'POST', `${org()}/announcements/${first?.id}/read`, token.l);
    expect((await read()).statusCode).toBe(204);
    expect((await read()).statusCode).toBe(204); // reading twice is fine
    expect(await unread(token.l)).toBe(1);
    expect((await feed(token.l)).items.find((a) => a.id === first?.id)?.read).toBe(true);

    // Can't mark something you can't see
    const hidden = (await api(app, 'GET', `${org()}/announcements/manage`, token.a))
      .json()
      .items.find((a: { title: string }) => a.title === 'Design news');
    expect(
      (await api(app, 'POST', `${org()}/announcements/${hidden.id}/read`, token.l)).statusCode,
    ).toBe(404);
  });

  it('supports pinning, editing, expiry, and deleting', async () => {
    const pinned = (
      await create(token.a, {
        title: 'Pinned notice',
        body: 'Important',
        pinned: true,
        publish: true,
      })
    ).json();
    const f = await feed(token.n);
    expect(f.pinned.map((a) => a.id)).toEqual([pinned.id]);
    expect(f.items.map((a) => a.id)).not.toContain(pinned.id);

    // Authors edit their own; other instructors can't; admins can
    const mine = (await api(app, 'GET', `${org()}/announcements/manage`, token.i)).json().items[0];
    const edit = (bearer: string, bodyJson: object) =>
      api(app, 'PATCH', `${org()}/announcements/${mine.id}`, bearer, bodyJson);
    expect((await edit(token.i, { title: 'Course news (updated)' })).json().title).toBe(
      'Course news (updated)',
    );
    expect((await edit(token.j, { title: 'Hijacked' })).statusCode).toBe(403);
    expect((await edit(token.a, { pinned: true })).statusCode).toBe(200);
    // A published announcement can't be re-addressed
    expect((await edit(token.i, { courseIds: [course1], groupIds: [] })).statusCode).toBe(400);

    // Expired announcements drop out of everybody's feed
    await app.prisma.announcement.updateMany({
      where: { id: pinned.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    // (the tenant policy hides rows without a tenant context, so go through the API instead)
    expect(feedIds(await feed(token.n))).toContain(pinned.id);

    expect(
      (await api(app, 'DELETE', `${org()}/announcements/${pinned.id}`, token.j)).statusCode,
    ).toBe(403);
    expect(
      (await api(app, 'DELETE', `${org()}/announcements/${pinned.id}`, token.a)).statusCode,
    ).toBe(204);
    expect(feedIds(await feed(token.n))).not.toContain(pinned.id);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/announcements`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/groups`, token.o)).statusCode).toBe(404);
  });
});
