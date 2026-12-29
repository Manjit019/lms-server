import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { FakeLiveKit } from '../infra/livekit/livekit.js';
import { fakeMailer, jobContext, api, registerUser, type App } from './helpers.js';
import { pruneRecordings } from '../jobs/handlers/prune-recordings.js';
import { roomName } from '../modules/live/live.rooms.js';
import { withTenant } from '../shared/db/tenant.js';

const NAMES = ['a', 'i', 'l', 'o'] as const;
type Name = (typeof NAMES)[number];
const MIN = 60_000;

describe('live recordings', () => {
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
  let lessonId = '';
  let sessionId = '';
  let room = '';
  let recordingId = '';
  let egressId = '';
  let fileKey = '';

  const fake = () => app.livekit as FakeLiveKit;
  const org = () => `/orgs/${orgId}`;
  const rec = (path = '') => `${org()}/live-sessions/${sessionId}/recordings${path}`;
  const webhook = (event: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/livekit',
      headers: { 'content-type': 'application/webhook+json' },
      payload: JSON.stringify(event),
    });
  const egressEvent = (status: string, extra: object = {}) =>
    webhook({
      id: randomUUID(),
      event: status === 'COMPLETE' || status === 'FAILED' ? 'egress_ended' : 'egress_updated',
      roomName: room,
      identity: null,
      at: Date.now(),
      egress: {
        id: egressId,
        status,
        error: null,
        durationSeconds: null,
        sizeBytes: null,
        ...extra,
      },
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
    await api(app, 'POST', `${org()}/members`, token.a, { email: emails.i, role: 'INSTRUCTOR' });
    await api(app, 'POST', `${org()}/members`, token.a, { email: emails.l, role: 'LEARNER' });

    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Rec Course',
        slug: `rec-${run}`,
      })
    ).json().id;
    const section = await api(app, 'POST', `${org()}/courses/${courseId}/sections`, token.a, {
      title: 'S1',
    });
    lessonId = (
      await api(
        app,
        'POST',
        `${org()}/courses/${courseId}/sections/${section.json().id}/lessons`,
        token.a,
        {
          type: 'TEXT',
          title: 'Lesson',
          content: 'x',
        },
      )
    ).json().id;
    await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
    await api(app, 'PUT', `${org()}/courses/${courseId}/instructors`, token.a, { userIds: [id.i] });
    await api(app, 'POST', `${org()}/courses/${courseId}/enroll`, token.l);

    sessionId = (
      await api(app, 'POST', `${org()}/courses/${courseId}/live-sessions`, token.i, {
        title: 'Recorded Workshop',
        startsAt: new Date(Date.now() + 5 * MIN).toISOString(),
        durationMinutes: 60,
      })
    ).json().id;
    room = roomName(orgId, sessionId);
    await webhook({
      id: randomUUID(),
      event: 'room_started',
      roomName: room,
      identity: null,
      at: Date.now(),
    });
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('keeps recording off until an organization turns it on', async () => {
    expect((await api(app, 'POST', rec(), token.i)).statusCode).toBe(403);
    // Settings store only overrides, so the section is enough
    await app.prisma.organization.update({
      where: { id: orgId },
      data: { settings: { live: { recordingEnabled: true } } },
    });
  });

  it('starts a recording for course staff only, one at a time', async () => {
    expect((await api(app, 'POST', rec(), token.l)).statusCode).toBe(403);
    expect((await api(app, 'POST', rec(), token.o)).statusCode).toBe(404);

    const started = await api(app, 'POST', rec(), token.i);
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({
      status: 'STARTING',
      published: false,
      sessionTitle: 'Recorded Workshop',
    });
    recordingId = started.json().id;

    const call = fake().recordings.at(-1);
    egressId = call?.egressId ?? '';
    fileKey = call?.filepath ?? '';
    expect(call?.room).toBe(room);
    expect(fileKey).toBe(`orgs/${orgId}/recordings/${sessionId}/${recordingId}.mp4`);
    expect(fake().sent).toContainEqual(
      expect.objectContaining({ topic: 'recording', payload: { recording: true } }),
    );

    expect((await api(app, 'POST', rec(), token.i)).statusCode).toBe(409); // already recording
  });

  it('follows the recorder through its webhooks and never moves backwards', async () => {
    await egressEvent('ACTIVE');
    expect((await api(app, 'GET', rec(), token.i)).json()[0].status).toBe('RECORDING');

    expect((await api(app, 'POST', rec(`/${recordingId}/stop`), token.l)).statusCode).toBe(403);
    expect((await api(app, 'POST', rec(`/${recordingId}/stop`), token.i)).json().status).toBe(
      'PROCESSING',
    );
    expect(fake().stopped).toContain(egressId);

    await egressEvent('COMPLETE', { durationSeconds: 3600, sizeBytes: 12345 });
    expect((await api(app, 'GET', rec(), token.i)).json()[0]).toMatchObject({
      status: 'READY',
      durationSeconds: 3600,
      sizeBytes: 12345,
    });

    await egressEvent('ACTIVE'); // a late, out-of-order event changes nothing
    expect((await api(app, 'GET', rec(), token.i)).json()[0].status).toBe('READY');

    // Stand in for Egress: put the file where it would have written it
    await app.storage.put(fileKey, Readable.from(Buffer.from('fake mp4 bytes')), {
      contentType: 'video/mp4',
    });
  });

  it('hides a recording from learners until it is published', async () => {
    expect((await api(app, 'GET', rec(), token.l)).json()).toEqual([]);
    expect((await api(app, 'GET', rec(`/${recordingId}/playback`), token.l)).statusCode).toBe(404);
    expect((await api(app, 'GET', rec(`/${recordingId}/playback`), token.o)).statusCode).toBe(404);

    const staff = await api(app, 'GET', rec(`/${recordingId}/playback`), token.i);
    expect(staff.statusCode).toBe(200);
    expect(await (await fetch(staff.json().url as string)).text()).toBe('fake mp4 bytes');
  });

  it('publishes to learners and links a lesson', async () => {
    const patch = (bearer: string, body: object) =>
      api(app, 'PATCH', rec(`/${recordingId}`), bearer, body);
    expect((await patch(token.l, { published: true })).statusCode).toBe(403);
    expect((await patch(token.i, { lessonId: randomUUID() })).statusCode).toBe(400); // not in this course

    const published = await patch(token.i, { published: true, lessonId });
    expect(published.json()).toMatchObject({ published: true, lessonId });

    const learnerList = (await api(app, 'GET', rec(), token.l)).json();
    expect(learnerList).toHaveLength(1);
    expect(learnerList[0].error).toBeNull();

    const playback = await api(app, 'GET', rec(`/${recordingId}/playback`), token.l);
    expect(playback.statusCode).toBe(200);
    expect(await (await fetch(playback.json().url as string)).text()).toBe('fake mp4 bytes');

    const forLesson = await api(
      app,
      'GET',
      `${org()}/courses/${courseId}/lessons/${lessonId}/recordings`,
      token.l,
    );
    expect(forLesson.json()).toHaveLength(1);
    expect(
      (
        await api(
          app,
          'GET',
          `${org()}/courses/${courseId}/lessons/${lessonId}/recordings`,
          token.o,
        )
      ).statusCode,
    ).toBe(404);

    await patch(token.i, { published: false });
    expect((await api(app, 'GET', rec(), token.l)).json()).toEqual([]);
  });

  it('records a failure and lets staff clean it up', async () => {
    const started = await api(app, 'POST', rec(), token.i);
    expect(started.statusCode).toBe(201);
    const failedId = started.json().id as string;
    egressId = fake().recordings.at(-1)?.egressId ?? '';

    expect((await api(app, 'DELETE', rec(`/${failedId}`), token.i)).statusCode).toBe(409); // still running
    await webhook({
      id: randomUUID(),
      event: 'egress_ended',
      roomName: room,
      identity: null,
      at: Date.now(),
      egress: {
        id: egressId,
        status: 'FAILED',
        error: 'out of disk',
        durationSeconds: null,
        sizeBytes: null,
      },
    });

    const failed = (await api(app, 'GET', rec(), token.i))
      .json()
      .find((r: { id: string }) => r.id === failedId);
    expect(failed).toMatchObject({ status: 'FAILED', error: 'out of disk' });
    expect((await api(app, 'GET', rec(), token.l)).json()).toEqual([]);

    expect((await api(app, 'DELETE', rec(`/${failedId}`), token.l)).statusCode).toBe(403);
    expect((await api(app, 'DELETE', rec(`/${failedId}`), token.i)).statusCode).toBe(200);
  });

  it('deletes recordings past the retention period, files included', async () => {
    const url = (await api(app, 'GET', rec(`/${recordingId}/playback`), token.i)).json()
      .url as string;
    expect((await fetch(url)).status).toBe(200);

    await withTenant(app.prisma, orgId, async (db) => {
      await db.$executeRaw`
          UPDATE live_recordings
          SET
            started_at = NOW() - INTERVAL '100 days',
            ended_at = NOW() - INTERVAL '100 days'
          WHERE id = ${recordingId}::uuid
        `;

      const check = await db.liveRecording.findUnique({
        where: { id: recordingId },
      });

      console.log('UPDATED RECORDING:', check?.startedAt, check?.endedAt);
    });

    const ctx = { ...jobContext(app, fakeMailer().mailer), storage: app.storage };
    await pruneRecordings(ctx, { days: 90 });

    expect((await api(app, 'GET', rec(), token.i)).json()).toEqual([]);
    expect((await fetch(url)).status).toBe(404);
  });
});
