import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { FakeLiveKit } from '../infra/livekit/livekit.js';
import { rewritePlaylist } from '../modules/live/live.stream.hls.js';
import { roomName } from '../modules/live/live.rooms.js';
import { api, registerUser, type App } from './helpers.js';

const NAMES = ['a', 'i', 'l', 'm', 'o'] as const;
type Name = (typeof NAMES)[number];
const MIN = 60_000;

const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:4',
  '#EXTINF:4.000,',
  'seg_00001.ts',
  '#EXTINF:4.000,',
  'seg_00002.ts',
].join('\n');

describe('hls playlist rewriting', () => {
  it('signs segment lines and leaves tags alone', async () => {
    const out = await rewritePlaylist(PLAYLIST, async (name) => `https://s3.test/${name}?sig=1`);
    expect(out).toContain('#EXTINF:4.000,');
    expect(out).toContain('https://s3.test/seg_00001.ts?sig=1');
    expect(out).not.toContain('\nseg_00001.ts');
  });

  it('refuses entries that are not plain segment names', async () => {
    const sign = async (name: string) => name;
    await expect(rewritePlaylist('#EXTM3U\n../secret.ts', sign)).rejects.toThrow();
    await expect(rewritePlaylist('#EXTM3U\nhttps://evil.test/x.ts', sign)).rejects.toThrow();
  });
});

describe('live streaming', () => {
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
  let sessionId = '';
  let room = '';
  let egressId = '';
  let dir = '';
  let playlistUrl = '';

  const fake = () => app.livekit as FakeLiveKit;
  const org = () => `/orgs/${orgId}`;
  const live = (path = '') => `${org()}/live-sessions/${sessionId}${path}`;
  const decode = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString());
  const webhook = (event: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/livekit',
      headers: { 'content-type': 'application/webhook+json' },
      payload: JSON.stringify(event),
    });
  const egressEvent = (status: string) =>
    webhook({
      id: randomUUID(),
      event: status === 'COMPLETE' ? 'egress_ended' : 'egress_updated',
      roomName: room,
      identity: null,
      at: Date.now(),
      egress: { id: egressId, status, error: null, durationSeconds: null, sizeBytes: null },
    });
  const createSession = (mode: string) =>
    api(app, 'POST', `${org()}/courses/${courseId}/live-sessions`, token.i, {
      title: 'Town Hall',
      startsAt: new Date(Date.now() + 5 * MIN).toISOString(),
      durationMinutes: 60,
      mode,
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
    for (const name of ['l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[name], role: 'LEARNER' });
    }
    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Stream Course',
        slug: `stream-${run}`,
      })
    ).json().id;
    await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
    await api(app, 'PUT', `${org()}/courses/${courseId}/instructors`, token.a, { userIds: [id.i] });
    for (const name of ['l', 'm'] as const)
      await api(app, 'POST', `${org()}/courses/${courseId}/enroll`, token[name]);

    const created = await createSession('BROADCAST');
    expect(created.json().mode).toBe('BROADCAST');
    sessionId = created.json().id;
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

  it('keeps streaming off until an organization turns it on', async () => {
    expect((await api(app, 'POST', live('/stream/start'), token.i)).statusCode).toBe(403);
    await app.prisma.organization.update({
      where: { id: orgId },
      data: { settings: { live: { streamingEnabled: true } } },
    });
  });

  it('starts a stream for staff only, one at a time', async () => {
    expect((await api(app, 'GET', live('/stream'), token.l)).json()).toMatchObject({
      status: 'OFFLINE',
    });
    expect((await api(app, 'POST', live('/stream/start'), token.l)).statusCode).toBe(403);
    expect((await api(app, 'POST', live('/stream/start'), token.o)).statusCode).toBe(404);

    const started = await api(app, 'POST', live('/stream/start'), token.i);
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ status: 'STARTING', viewers: 0 });

    const call = fake().streams.at(-1);
    egressId = call?.egressId ?? '';
    dir = call?.dir ?? '';
    expect(call?.room).toBe(room);
    expect(dir).toMatch(new RegExp(`^orgs/${orgId}/streams/${sessionId}/`));
    expect((await api(app, 'POST', live('/stream/start'), token.i)).statusCode).toBe(409);

    await egressEvent('ACTIVE');
    const learner = (await api(app, 'GET', live('/stream'), token.l)).json();
    expect(learner).toMatchObject({ status: 'LIVE', viewers: null, error: null }); // no staff numbers for learners
  });

  it('serves a signed playlist only to people with a viewer link', async () => {
    expect((await api(app, 'POST', live('/stream/watch'), token.o)).statusCode).toBe(404);
    const watch = await api(app, 'POST', live('/stream/watch'), token.l);
    expect(watch.statusCode).toBe(200);
    playlistUrl = watch.json().playlistUrl as string;
    expect(playlistUrl).toMatch(/^\/api\/v1\/live-stream\/.+\/playlist\.m3u8$/);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/live-stream/not-a-real-token-at-all-123/playlist.m3u8',
        })
      ).statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'GET', url: playlistUrl })).statusCode).toBe(503); // nothing written yet

    // Stand in for Egress
    await app.storage.put(`${dir}/live.m3u8`, Readable.from(Buffer.from(PLAYLIST)), {
      contentType: 'application/vnd.apple.mpegurl',
    });
    await app.storage.put(`${dir}/seg_00001.ts`, Readable.from(Buffer.from('segment-one')), {
      contentType: 'video/mp2t',
    });
    await app.storage.put(`${dir}/seg_00002.ts`, Readable.from(Buffer.from('segment-two')), {
      contentType: 'video/mp2t',
    });

    const playlist = await app.inject({ method: 'GET', url: playlistUrl });
    expect(playlist.statusCode).toBe(200);
    expect(playlist.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    const urls = playlist.body.split('\n').filter((line) => line.startsWith('http'));
    expect(urls).toHaveLength(2);
    expect(await (await fetch(urls[0] as string)).text()).toBe('segment-one');

    // The host sees the audience
    expect((await api(app, 'GET', live('/stream'), token.i)).json().viewers).toBe(1);
  });

  it('counts viewers as attendees when the stream ends', async () => {
    // Pretend the learner watched for two minutes, and M tuned in too
    await app.redis.hset(`live:watch:${await streamIdOf()}`, id.l, '120000', id.m, '30000');

    expect((await api(app, 'POST', live('/stream/stop'), token.l)).statusCode).toBe(403);
    expect((await api(app, 'POST', live('/stream/stop'), token.i)).json().status).toBe('ENDING');
    expect(fake().stopped).toContain(egressId);
    await egressEvent('COMPLETE');

    const ended = (await api(app, 'GET', live('/stream'), token.i)).json();
    expect(ended).toMatchObject({ status: 'ENDED', uniqueViewers: 2, viewers: null });

    const report = (await api(app, 'GET', live('/attendance'), token.i)).json();
    const l = report.learners.find((x: { userId: string }) => x.userId === id.l);
    expect(l).toMatchObject({ attended: true, minutes: 2, joinCount: 1 });
    expect(report.learners.find((x: { userId: string }) => x.userId === id.m)).toMatchObject({
      attended: false,
    }); // under five minutes

    // The viewer link stops working once the stream is over
    expect((await app.inject({ method: 'GET', url: playlistUrl })).statusCode).toBe(410);
    expect((await api(app, 'POST', live('/stream/watch'), token.l)).statusCode).toBe(409);
  });

  it('keeps learners out of a broadcast room unless they are invited', async () => {
    expect((await api(app, 'POST', live('/join'), token.l)).statusCode).toBe(409);
    const host = await api(app, 'POST', live('/join'), token.i);
    expect(host.statusCode).toBe(200);

    expect((await api(app, 'PUT', live(`/guests/${id.l}`), token.l)).statusCode).toBe(403);
    expect((await api(app, 'PUT', live(`/guests/${id.o}`), token.i)).statusCode).toBe(404); // not enrolled
    expect((await api(app, 'PUT', live(`/guests/${id.l}`), token.i)).statusCode).toBe(200);

    const guest = await api(app, 'POST', live('/join'), token.l);
    expect(guest.statusCode).toBe(200);
    expect(decode(guest.json().token)).toMatchObject({ canPublish: true, admin: false });

    await api(app, 'DELETE', live(`/guests/${id.l}`), token.i);
    expect((await api(app, 'POST', live('/join'), token.l)).statusCode).toBe(409);
    expect(fake().removed).toContain(id.l);
  });

  // The stream row is not visible without a tenant context, so read its id through the API
  async function streamIdOf() {
    return (await api(app, 'GET', live('/stream'), token.i)).json().streamId as string;
  }
});
