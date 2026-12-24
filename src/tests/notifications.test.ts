import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { deliverPendingEmails } from '../jobs/handlers/deliver-notification-emails.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { pruneHistory } from '../jobs/handlers/prune-history.js';
import { recordEvent, type EventMap } from '../modules/events/events.js';
import { api, fakeMailer, PASSWORD, registerUser, waitFor, type App } from './helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };
const DAY = 24 * 60 * 60 * 1000;
const NAMES = ['a', 'l', 'm', 'n', 'p'] as const;
type Name = (typeof NAMES)[number];

describe('events and notifications', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = Object.fromEntries(NAMES.map((n) => [n, `${n}-${run}@example.com`])) as Record<
    Name,
    string
  >;
  const token = {} as Record<Name, string>;
  const id = {} as Record<Name, string>;
  let orgId = '';
  let courseId = '';
  let base = '';
  let origin = '';

  const deps = () => ({ prisma: app.prisma, redis: app.redis, log: quietLog });
  const notificationsFor = (userId: string) =>
    app.prisma.notification.findMany({ where: { userId }, orderBy: { id: 'asc' } });

  // Dispatches until the check passes. Other test files may be dispatching at the same
  // time, so one call isn't guaranteed to be the one that processes our events.
  const settle = <T>(check: () => Promise<T | false | undefined>) =>
    waitFor(async () => {
      await dispatchPendingEvents(deps());
      return check();
    });

  const eventProcessed = (type: string, actorId: string) =>
    settle(async () => {
      const event = await app.prisma.domainEvent.findFirst({ where: { type, actorId } });
      return event?.processedAt;
    });

  beforeAll(async () => {
    app = await buildApp();
    for (const name of NAMES) {
      const user = await registerUser(app, emails[name], name);
      token[name] = user.accessToken;
      id[name] = user.id;
    }

    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    for (const name of ['l', 'm', 'n', 'p'] as const) {
      await api(app, 'POST', `/orgs/${orgId}/members`, token.a, {
        email: emails[name],
        role: 'LEARNER',
      });
    }
    courseId = (
      await api(app, 'POST', `/orgs/${orgId}/courses`, token.a, {
        title: 'Eventful Course',
        slug: `eventful-${run}`,
      })
    ).json().id;
    base = `/orgs/${orgId}/courses/${courseId}`;
    await api(app, 'PATCH', `${base}/status`, token.a, { status: 'PUBLISHED' });
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('records an event in the same transaction as the change', async () => {
    expect((await api(app, 'POST', `${base}/enroll`, token.l)).statusCode).toBe(201);

    const events = await app.prisma.domainEvent.findMany({
      where: { type: 'enrollment.created', actorId: id.l },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ courseId, userId: id.l, enrolledBy: id.l });
  });

  it('turns events into notifications for the right people', async () => {
    const forCreator = await settle(async () =>
      (await notificationsFor(id.a)).find((n) => n.type === 'course.new_enrollment'),
    );
    expect(forCreator.title).toContain('Eventful Course');
    expect(forCreator.deliverInApp).toBe(true);
    expect(forCreator.emailStatus).toBe('NONE'); // in-app only by default

    // Enrolling yourself doesn't notify you
    expect(await notificationsFor(id.l)).toHaveLength(0);
  });

  it('notifies a learner by email when staff enroll them', async () => {
    const res = await api(app, 'POST', `${base}/enrollments`, token.a, { userId: id.m });
    expect(res.statusCode).toBe(201);

    const assigned = await settle(async () =>
      (await notificationsFor(id.m)).find((n) => n.type === 'enrollment.assigned'),
    );
    expect(assigned.emailStatus).toBe('PENDING');

    // The creator did this themselves, so they aren't told about it
    const forCreator = (await notificationsFor(id.a)).filter(
      (n) => n.type === 'course.new_enrollment',
    );
    expect(forCreator).toHaveLength(1);
  });

  it('serves an inbox with unread counts, pagination and read state', async () => {
    expect((await api(app, 'POST', `${base}/enroll`, token.n)).statusCode).toBe(201);
    await settle(
      async () =>
        (await notificationsFor(id.a)).filter((n) => n.type === 'course.new_enrollment').length >=
        2,
    );

    expect((await api(app, 'GET', '/notifications/unread-count', token.a)).json().count).toBe(2);

    const page1 = await api(app, 'GET', '/notifications?limit=1', token.a);
    expect(page1.json().items).toHaveLength(1);
    expect(page1.json().nextCursor).not.toBeNull();
    const page2 = await api(
      app,
      'GET',
      `/notifications?limit=1&cursor=${page1.json().nextCursor}`,
      token.a,
    );
    expect(page2.json().items).toHaveLength(1);
    expect(page2.json().items[0].id).not.toBe(page1.json().items[0].id);

    const firstId = page1.json().items[0].id as string;
    expect((await api(app, 'POST', `/notifications/${firstId}/read`, token.l)).statusCode).toBe(
      404,
    );
    expect((await api(app, 'POST', `/notifications/${firstId}/read`, token.a)).statusCode).toBe(
      204,
    );
    expect((await api(app, 'GET', '/notifications/unread-count', token.a)).json().count).toBe(1);

    expect((await api(app, 'POST', '/notifications/read-all', token.a)).statusCode).toBe(204);
    const unread = await api(app, 'GET', '/notifications?unreadOnly=true', token.a);
    expect(unread.json().items).toHaveLength(0);
  });

  it('is idempotent when an event is delivered twice', async () => {
    const event = await app.prisma.domainEvent.findFirstOrThrow({
      where: { type: 'enrollment.created', actorId: id.l },
    });
    const before = (await notificationsFor(id.a)).length;

    await app.prisma.domainEvent.update({ where: { id: event.id }, data: { processedAt: null } });
    await settle(async () => {
      const again = await app.prisma.domainEvent.findUnique({ where: { id: event.id } });
      return again?.processedAt;
    });

    expect((await notificationsFor(id.a)).length).toBe(before);
  });

  it('respects preferences, and refuses to mute security notices', async () => {
    const prefs = await api(app, 'GET', '/notifications/preferences', token.a);
    const entry = (
      prefs.json().preferences as { type: string; inApp: boolean; mandatory: boolean }[]
    ).find((p) => p.type === 'course.new_enrollment');
    expect(entry).toMatchObject({ inApp: true, mandatory: false });

    const mandatory = await api(app, 'PATCH', '/notifications/preferences', token.a, {
      preferences: [{ type: 'account.password_changed', email: false }],
    });
    expect(mandatory.statusCode).toBe(400);

    const off = await api(app, 'PATCH', '/notifications/preferences', token.a, {
      preferences: [{ type: 'course.new_enrollment', inApp: false, email: false }],
    });
    expect(off.statusCode).toBe(200);

    const before = (await notificationsFor(id.a)).length;
    expect((await api(app, 'POST', `${base}/enroll`, token.p)).statusCode).toBe(201);
    await eventProcessed('enrollment.created', id.p);
    expect((await notificationsFor(id.a)).length).toBe(before);
  });

  it('keeps going when one event fails, and retries it later with backoff', async () => {
    const bad = await recordEvent(app.prisma, 'enrollment.created', {
      orgId,
      actorId: id.a,
      payload: {} as EventMap['enrollment.created'], // the handler can't process this
    });
    await recordEvent(app.prisma, 'course.completed', {
      orgId,
      actorId: id.l,
      payload: { courseId, userId: id.l },
    });

    const congratulated = await settle(async () =>
      (await notificationsFor(id.l)).find((n) => n.type === 'course.completed'),
    );
    expect(congratulated.title).toContain('Eventful Course');

    const failed = await settle(async () => {
      const event = await app.prisma.domainEvent.findUnique({ where: { id: bad.id } });
      return event && event.attempts >= 1 && event;
    });
    expect(failed?.processedAt).toBeNull();
    expect(failed?.attempts).toBe(1);
    expect(failed?.lastError).not.toBeNull();
    expect(failed?.availableAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('sends mandatory security notices, with the email going to the right address', async () => {
    const change = await api(app, 'POST', '/users/me/password', token.l, {
      currentPassword: PASSWORD,
      newPassword: 'a-brand-new-password-1',
    });
    expect(change.statusCode).toBe(204);

    const notice = await settle(async () =>
      (await notificationsFor(id.l)).find((n) => n.type === 'account.password_changed'),
    );
    expect(notice.deliverInApp).toBe(true);
    expect(notice.emailStatus).toBe('PENDING');

    await recordEvent(app.prisma, 'account.email_changed', {
      actorId: id.m,
      payload: { userId: id.m, oldEmail: 'old-address@example.com', newEmail: emails.m },
    });
    const emailNotice = await settle(async () =>
      (await notificationsFor(id.m)).find((n) => n.type === 'account.email_changed'),
    );
    expect(emailNotice.emailTo).toBe('old-address@example.com');
  });

  it('delivers emails, retries failures with backoff, and gives up after five attempts', async () => {
    const { sent, mailer } = fakeMailer();
    const deliver = (via = mailer) =>
      deliverPendingEmails({ prisma: app.prisma, mailer: via, log: quietLog }, { batchSize: 100 });

    await waitFor(async () => {
      await deliver();
      return sent.some((mail) => mail.to === emails.m && mail.subject.includes('enrolled'));
    });
    await waitFor(async () => {
      await deliver();
      return sent.some((mail) => mail.to === 'old-address@example.com');
    });
    const assigned = await app.prisma.notification.findFirstOrThrow({
      where: { userId: id.m, type: 'enrollment.assigned' },
    });
    expect(assigned.emailStatus).toBe('SENT');
    expect(assigned.emailSentAt).not.toBeNull();

    // Now an unreliable mail server
    const failing = {
      send: async () => {
        throw new Error('smtp down');
      },
    };
    await recordEvent(app.prisma, 'account.password_changed', {
      actorId: id.n,
      payload: { userId: id.n },
    });
    const pending = await settle(async () =>
      (await notificationsFor(id.n)).find((n) => n.type === 'account.password_changed'),
    );
    const reload = () => app.prisma.notification.findUniqueOrThrow({ where: { id: pending.id } });

    const retry = await waitFor(async () => {
      await deliver(failing);
      const row = await reload();
      return row.emailAttempts >= 1 && row;
    });
    expect(retry.emailStatus).toBe('PENDING');
    expect(retry.emailAvailableAt.getTime()).toBeGreaterThan(Date.now());
    expect(retry.emailLastError).toBe('smtp down');

    // Pretend four attempts already happened: the fifth failure is final
    await app.prisma.notification.update({
      where: { id: pending.id },
      data: { emailAttempts: 4, emailAvailableAt: new Date() },
    });
    const dead = await waitFor(async () => {
      await deliver(failing);
      const row = await reload();
      return row.emailStatus === 'FAILED' && row;
    });
    expect(dead.emailAttempts).toBe(5);
  });

  it('streams notifications in real time and replays missed ones after a reconnect', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const openStream = async (bearer: string, lastEventId?: string) => {
      const controller = new AbortController();
      const res = await fetch(`${origin}/api/v1/notifications/stream`, {
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(lastEventId && { 'last-event-id': lastEventId }),
        },
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      return {
        res,
        async until(text: string, timeoutMs = 8000) {
          const deadline = Date.now() + timeoutMs;
          while (!buffer.includes(text)) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new Error(`Timed out waiting for "${text}"`);
            const chunk = await Promise.race([
              reader.read(),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`Timed out waiting for "${text}"`)), remaining),
              ),
            ]);
            if (chunk.done) throw new Error('The stream ended');
            buffer += decoder.decode(chunk.value, { stream: true });
          }
          return buffer;
        },
        close: () => controller.abort(),
      };
    };

    const completedCount = async () =>
      (await notificationsFor(id.l)).filter((n) => n.type === 'course.completed').length;
    const startCount = await completedCount(); // one exists from an earlier test

    const live = await openStream(token.l);
    expect(live.res.status).toBe(200);
    expect(live.res.headers.get('content-type')).toContain('text/event-stream');

    await recordEvent(app.prisma, 'course.completed', {
      orgId,
      actorId: id.l,
      payload: { courseId, userId: id.l },
    });
    await settle(async () => (await completedCount()) === startCount + 1);
    const received = await live.until('event: notification');
    const firstId = /id: ([0-9a-f-]{36})/.exec(received)?.[1];
    expect(firstId).toBeDefined();

    // A second notification arrives while "offline" from the client's point of view
    await recordEvent(app.prisma, 'course.completed', {
      orgId,
      actorId: id.l,
      payload: { courseId, userId: id.l },
    });
    const latest = await settle(async () => {
      const rows = (await notificationsFor(id.l)).filter((n) => n.type === 'course.completed');
      return rows.length === startCount + 2 && rows.at(-1);
    });
    live.close();

    const replay = await openStream(token.l, firstId);
    await replay.until(`id: ${latest.id}`);
    replay.close();
  });

  it('prunes old history and keeps recent data', async () => {
    const oldEvent = await app.prisma.domainEvent.create({
      data: {
        type: 'lesson.completed',
        orgId,
        payload: {},
        processedAt: new Date(Date.now() - 40 * DAY),
      },
    });
    const freshEvent = await app.prisma.domainEvent.create({
      data: { type: 'lesson.completed', orgId, payload: {}, processedAt: new Date() },
    });
    const oldRead = await app.prisma.notification.create({
      data: {
        userId: id.p,
        type: 'course.completed',
        title: 'Old',
        body: 'Old',
        dedupeKey: randomUUID(),
        deliverInApp: true,
        readAt: new Date(Date.now() - 100 * DAY),
      },
    });

    await pruneHistory({ prisma: app.prisma, log: quietLog });

    expect(await app.prisma.domainEvent.findUnique({ where: { id: oldEvent.id } })).toBeNull();
    expect(
      await app.prisma.domainEvent.findUnique({ where: { id: freshEvent.id } }),
    ).not.toBeNull();
    expect(await app.prisma.notification.findUnique({ where: { id: oldRead.id } })).toBeNull();
  });
});
