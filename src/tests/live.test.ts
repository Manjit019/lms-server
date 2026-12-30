import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { FakeLiveKit } from '../infra/livekit/livekit.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { liveMaintenance } from '../jobs/handlers/live-maintenance.js';
import { roomName } from '../modules/live/live.rooms.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'i', 'l', 'm', 'o'] as const;
type Name = (typeof NAMES)[number];
const MIN = 60_000;

describe('live sessions', () => {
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
  let soonId = '';
  let discussionId = '';

  const org = () => `/orgs/${orgId}`;
  const create = (bearer: string, minutesFromNow: number, extra: object = {}) =>
    api(app, 'POST', `${org()}/courses/${courseId}/live-sessions`, bearer, {
      title: 'Weekly Q&A',
      startsAt: new Date(Date.now() + minutesFromNow * MIN).toISOString(),
      durationMinutes: 60,
      ...extra,
    });
  const webhook = (event: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/livekit',
      headers: { 'content-type': 'application/webhook+json' },
      payload: JSON.stringify(event),
    });
  const decode = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString());

  beforeAll(async () => {
    app = await buildApp();
    for (const name of NAMES) {
      const user = await registerUser(app, emails[name], name);
      token[name] = user.accessToken;
      id[name] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    const roles = { i: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER' } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }
    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Live Course',
        slug: `live-${run}`,
      })
    ).json().id;
    await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
    await api(app, 'PUT', `${org()}/courses/${courseId}/instructors`, token.a, { userIds: [id.i] });
    for (const name of ['l', 'm'] as const)
      await api(app, 'POST', `${org()}/courses/${courseId}/enroll`, token[name]);
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('lets course staff schedule sessions and nobody else', async () => {
    expect((await create(token.l, 60)).statusCode).toBe(403);
    expect((await create(token.i, -60)).statusCode).toBe(400); // in the past

    const created = await create(token.i, 10);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      status: 'SCHEDULED',
      mode: 'LECTURE',
      courseTitle: 'Live Course',
    });
    soonId = created.json().id;

    expect((await api(app, 'GET', `${org()}/live-sessions/${soonId}`, token.l)).statusCode).toBe(
      200,
    );
    expect((await api(app, 'GET', `${org()}/live-sessions/${soonId}`, token.o)).statusCode).toBe(
      404,
    );
    expect((await api(app, 'GET', `${org()}/live-sessions`, token.l)).json()).toHaveLength(1);
  });

  it('gives learners and instructors different permissions when joining', async () => {
    const learner = await api(app, 'POST', `${org()}/live-sessions/${soonId}/join`, token.l);
    expect(learner.statusCode).toBe(200);
    expect(learner.json()).toMatchObject({ role: 'participant', canPublish: false });
    const lGrant = decode(learner.json().token) as {
      canPublish: boolean;
      admin: boolean;
      identity: string;
    };
    expect(lGrant).toMatchObject({ canPublish: false, admin: false, identity: id.l });

    const host = await api(app, 'POST', `${org()}/live-sessions/${soonId}/join`, token.i);
    expect(host.json()).toMatchObject({ role: 'host', canPublish: true });
    expect(decode(host.json().token)).toMatchObject({ admin: true, canPublish: true });

    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${soonId}/join`, token.o)).statusCode,
    ).toBe(404);
    expect((app.livekit as FakeLiveKit).rooms).toContain(roomName(orgId, soonId));
  });

  it('opens the room only shortly before the start', async () => {
    const later = (await create(token.i, 180, { mode: 'DISCUSSION' })).json().id as string;

    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${later}/join`, token.l)).statusCode,
    ).toBe(409);

    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${later}/join`, token.i)).statusCode,
    ).toBe(409);

    // Separate session for testing learner access.
    const soon = (await create(token.i, 40, { mode: 'DISCUSSION' })).json().id as string;

    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${soon}/join`, token.l)).statusCode,
    ).toBe(409);

    const host = await api(app, 'POST', `${org()}/live-sessions/${soon}/join`, token.i);
    expect(host.statusCode).toBe(200);
  });

  it('lets learners speak in discussion mode', async () => {
    const created = await create(token.i, 10, { mode: 'DISCUSSION' });

    expect(created.statusCode).toBe(201);

    discussionId = created.json().id;

    const session = await api(app, 'GET', `${org()}/live-sessions/${discussionId}`, token.i);

    expect(session.json().mode).toBe('DISCUSSION');

    const learner = await api(app, 'POST', `${org()}/live-sessions/${discussionId}/join`, token.l);

    expect(learner.statusCode).toBe(200);

    expect(learner.json()).toMatchObject({
      role: 'participant',
      canPublish: true,
    });

    expect(decode(learner.json().token)).toMatchObject({
      canPublish: true,
      admin: false,
      identity: id.l,
    });
  });

  it('tracks attendance from webhooks, ignoring duplicates', async () => {
    const room = roomName(orgId, soonId);
    const start = Date.now();

    expect(
      (
        await webhook({
          id: randomUUID(),
          event: 'room_started',
          roomName: room,
          identity: null,
          at: start,
        })
      ).statusCode,
    ).toBe(200);
    expect((await api(app, 'GET', `${org()}/live-sessions/${soonId}`, token.l)).json().status).toBe(
      'LIVE',
    );

    const joined = {
      id: randomUUID(),
      event: 'participant_joined',
      roomName: room,
      identity: id.l,
      at: start,
    };
    await webhook(joined);
    await webhook(joined); // the same event again
    await webhook({
      id: randomUUID(),
      event: 'participant_left',
      roomName: room,
      identity: id.l,
      at: start + 10 * MIN,
    });

    // A rejoin adds more time
    await webhook({
      id: randomUUID(),
      event: 'participant_joined',
      roomName: room,
      identity: id.l,
      at: start + 20 * MIN,
    });
    await webhook({
      id: randomUUID(),
      event: 'participant_left',
      roomName: room,
      identity: id.l,
      at: start + 25 * MIN,
    });

    const report = (
      await api(app, 'GET', `${org()}/live-sessions/${soonId}/attendance`, token.i)
    ).json();
    expect(report.summary).toMatchObject({ invited: 2, attended: 1, attendanceRate: 50 });
    const l = report.learners.find((x: { userId: string }) => x.userId === id.l);
    expect(l).toMatchObject({ attended: true, minutes: 15, joinCount: 2, attendancePercent: 25 });
    expect(report.learners.find((x: { userId: string }) => x.userId === id.m)).toMatchObject({
      attended: false,
      minutes: 0,
    });

    expect(
      (await api(app, 'GET', `${org()}/live-sessions/${soonId}/attendance`, token.l)).statusCode,
    ).toBe(403);
  });

  it('ignores webhooks for unknown rooms and rejects garbage', async () => {
    const stranger = await webhook({
      id: randomUUID(),
      event: 'room_started',
      roomName: 'not-ours',
      identity: null,
      at: Date.now(),
    });

    expect(stranger.statusCode).toBe(200);

    const garbage = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/livekit',
      headers: {
        'content-type': 'application/json',
      },
      payload: 'not json',
    });

    expect(garbage.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('ends a session and disconnects everyone', async () => {
    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${soonId}/end`, token.l)).statusCode,
    ).toBe(403);
    const ended = await api(app, 'POST', `${org()}/live-sessions/${soonId}/end`, token.i);
    expect(ended.json().status).toBe('ENDED');
    expect((app.livekit as FakeLiveKit).deleted).toContain(roomName(orgId, soonId));
    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${soonId}/join`, token.l)).statusCode,
    ).toBe(409);
  });

  it('cancels a session and tells learners', async () => {
    const id2 = (await create(token.i, 120)).json().id as string;
    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${id2}/cancel`, token.l)).statusCode,
    ).toBe(403);
    expect(
      (await api(app, 'POST', `${org()}/live-sessions/${id2}/cancel`, token.i)).json().status,
    ).toBe('CANCELLED');
    expect(
      (await api(app, 'PATCH', `${org()}/live-sessions/${id2}`, token.i, { title: 'New title' }))
        .statusCode,
    ).toBe(409);
    expect((await api(app, 'POST', `${org()}/live-sessions/${id2}/join`, token.l)).statusCode).toBe(
      409,
    );

    const notice = await waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return app.prisma.notification.findFirst({ where: { userId: id.l, type: 'live.cancelled' } });
    });
    expect(notice.title).toBe('Cancelled: Weekly Q&A');
  });

  it('reminds learners before a session starts', async () => {
    await create(token.i, 12, { title: 'Reminder test' });
    await liveMaintenance({ prisma: app.prisma, log: quietLog });
    await liveMaintenance({ prisma: app.prisma, log: quietLog }); // a second run must not remind again

    const notice = await waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return app.prisma.notification.findFirst({
        where: { userId: id.l, type: 'live.starting', title: 'Reminder test starts soon' },
      });
    });
    expect(notice.title).toBe('Reminder test starts soon');
    expect(
      await app.prisma.notification.count({
        where: { userId: id.l, title: 'Reminder test starts soon' },
      }),
    ).toBe(1);
  });
});
