import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { FakeLiveKit } from '../infra/livekit/livekit.js';
import { roomName } from '../modules/live/live.rooms.js';
import { api, registerUser, type App } from './helpers.js';

const NAMES = ['a', 'i', 'l', 'm', 'o'] as const;
type Name = (typeof NAMES)[number];
const MIN = 60_000;

describe('live room controls', () => {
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

  const fake = () => app.livekit as FakeLiveKit;
  const org = () => `/orgs/${orgId}`;
  const live = (path = '') => `${org()}/live-sessions/${sessionId}${path}`;
  const person = (name: Name) =>
    fake()
      .participants.get(room)
      ?.find((p) => p.identity === id[name]);
  const decode = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString());
  const webhook = (event: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/livekit',
      headers: { 'content-type': 'application/webhook+json' },
      payload: JSON.stringify(event),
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
    const roles = { i: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER' } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }
    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Room Course',
        slug: `room-${run}`,
      })
    ).json().id;
    await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
    await api(app, 'PUT', `${org()}/courses/${courseId}/instructors`, token.a, { userIds: [id.i] });
    for (const name of ['l', 'm'] as const)
      await api(app, 'POST', `${org()}/courses/${courseId}/enroll`, token[name]);

    const created = await api(app, 'POST', `${org()}/courses/${courseId}/live-sessions`, token.i, {
      title: 'Workshop',
      startsAt: new Date(Date.now() + 5 * MIN).toISOString(),
      durationMinutes: 60,
    });
    sessionId = created.json().id;
    room = roomName(orgId, sessionId);
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('refuses room controls until the session is live and people are in the room', async () => {
    expect((await api(app, 'PUT', live('/hand'), token.l)).statusCode).toBe(409); // not live yet

    await webhook({
      id: randomUUID(),
      event: 'room_started',
      roomName: room,
      identity: null,
      at: Date.now(),
    });
    expect((await api(app, 'GET', live(), token.l)).json().status).toBe('LIVE');
    expect((await api(app, 'PUT', live('/hand'), token.l)).statusCode).toBe(409); // not in the room

    fake().addParticipant(room, id.i, 'i');
    fake().addParticipant(room, id.l, 'l');
    fake().addParticipant(room, id.m, 'm');
  });

  it('queues raised hands in order and lets the host promote and demote', async () => {
    expect((await api(app, 'PUT', live('/hand'), token.m)).statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await api(app, 'PUT', live('/hand'), token.l)).statusCode).toBe(200);

    expect((await api(app, 'GET', live('/participants'), token.l)).statusCode).toBe(403);
    expect((await api(app, 'GET', live('/participants'), token.o)).statusCode).toBe(404);
    const queue = (await api(app, 'GET', live('/participants'), token.i)).json();
    expect(
      queue
        .filter((p: { handRaisedAt: string | null }) => p.handRaisedAt)
        .map((p: { name: string }) => p.name),
    ).toEqual(['m', 'l']);

    // Promote L: hand goes down, permission goes up
    expect(
      (await api(app, 'POST', live(`/participants/${id.l}/promote`), token.l)).statusCode,
    ).toBe(403);
    expect(
      (await api(app, 'POST', live(`/participants/${id.l}/promote`), token.i)).statusCode,
    ).toBe(200);
    expect(person('l')).toMatchObject({ canPublish: true, handRaisedAt: null });
    expect(fake().sent).toContainEqual(expect.objectContaining({ topic: 'speaker', to: [id.l] }));

    // A promoted learner who reconnects gets a token that can speak
    const rejoin = await api(app, 'POST', live('/join'), token.l);
    expect(decode(rejoin.json().token)).toMatchObject({ canPublish: true });
    expect((await api(app, 'PUT', live('/hand'), token.l)).statusCode).toBe(409); // already allowed to speak

    await api(app, 'POST', live(`/participants/${id.l}/demote`), token.i);
    expect(person('l')?.canPublish).toBe(false);
    const after = await api(app, 'POST', live('/join'), token.l);
    expect(decode(after.json().token)).toMatchObject({ canPublish: false });

    // Lowering a hand
    expect((await api(app, 'DELETE', live('/hand'), token.m)).json()).toEqual({ raisedAt: null });
    expect(person('m')?.handRaisedAt).toBeNull();
  });

  it('mutes learners but protects instructors', async () => {
    expect((await api(app, 'POST', live(`/participants/${id.m}/mute`), token.l)).statusCode).toBe(
      403,
    );
    const muted = await api(app, 'POST', live(`/participants/${id.m}/mute`), token.i);
    expect(muted.json()).toEqual({ muted: 1 });
    expect(fake().muted).toContain(id.m);
    expect((await api(app, 'POST', live(`/participants/${id.i}/mute`), token.i)).statusCode).toBe(
      403,
    );
    expect(
      (await api(app, 'POST', live(`/participants/${id.i}/remove`), token.i, { ban: true }))
        .statusCode,
    ).toBe(403);
  });

  it('removes and bans a participant, and keeps them out', async () => {
    expect(
      (await api(app, 'POST', live(`/participants/${id.m}/remove`), token.i, { ban: true }))
        .statusCode,
    ).toBe(200);
    expect(fake().removed).toContain(id.m);
    expect((await api(app, 'POST', live('/join'), token.m)).statusCode).toBe(403);

    // An unexpired token reconnects: the webhook removes them again and records no attendance
    const before = fake().removed.filter((x) => x === id.m).length;
    await webhook({
      id: randomUUID(),
      event: 'participant_joined',
      roomName: room,
      identity: id.m,
      at: Date.now(),
    });
    expect(fake().removed.filter((x) => x === id.m).length).toBe(before + 1);
    expect(await app.prisma.liveAttendance.count({ where: { sessionId, userId: id.m } })).toBe(0);

    expect((await api(app, 'DELETE', live(`/bans/${id.m}`), token.i)).statusCode).toBe(200);
    expect((await api(app, 'POST', live('/join'), token.m)).statusCode).toBe(200);
    fake().addParticipant(room, id.m, 'm');
  });

  it('locks chat for learners, including people who rejoin', async () => {
    expect((await api(app, 'POST', live('/chat/lock'), token.l)).statusCode).toBe(403);
    expect((await api(app, 'POST', live('/chat/lock'), token.i)).json()).toEqual({
      chatEnabled: false,
    });

    expect(person('l')?.canPublishData).toBe(false);
    expect(person('i')?.canPublishData).toBe(true); // the host can still talk
    expect(fake().sent).toContainEqual(
      expect.objectContaining({ topic: 'chat-state', payload: { enabled: false } }),
    );
    expect(decode((await api(app, 'POST', live('/join'), token.l)).json().token)).toMatchObject({
      canPublishData: false,
    });
    expect(decode((await api(app, 'POST', live('/join'), token.i)).json().token)).toMatchObject({
      canPublishData: true,
    });

    await api(app, 'POST', live('/chat/unlock'), token.i);
    expect(person('l')?.canPublishData).toBe(true);
  });

  it('runs a poll from opening to closing', async () => {
    const body = { question: 'Ready to move on?', options: ['Yes', 'No'] };
    expect((await api(app, 'POST', live('/polls'), token.l, body)).statusCode).toBe(403);
    expect(
      (
        await api(app, 'POST', live('/polls'), token.i, {
          question: 'One option',
          options: ['Only'],
        })
      ).statusCode,
    ).toBe(400);

    const created = await api(app, 'POST', live('/polls'), token.i, body);
    expect(created.statusCode).toBe(201);
    const pollId = created.json().id as string;
    expect(fake().sent).toContainEqual(
      expect.objectContaining({
        topic: 'poll',
        payload: expect.objectContaining({ type: 'opened' }),
      }),
    );
    expect((await api(app, 'POST', live('/polls'), token.i, body)).statusCode).toBe(409); // one at a time

    const vote = (name: Name, optionIndex: number) =>
      api(app, 'PUT', live(`/polls/${pollId}/vote`), token[name], { optionIndex });
    expect((await vote('i', 0)).statusCode).toBe(403); // instructors don't vote
    expect((await vote('o', 0)).statusCode).toBe(404);
    expect((await vote('l', 7)).statusCode).toBe(400);
    expect((await vote('l', 1)).statusCode).toBe(200);
    expect((await vote('l', 0)).json().myVote).toBe(0); // changed their mind
    await vote('m', 1);

    // Learners see no results while it is open; the host sees them live
    const learnerView = (await api(app, 'GET', live('/polls'), token.l)).json()[0];
    expect(learnerView).toMatchObject({
      status: 'OPEN',
      results: null,
      totalVotes: null,
      myVote: 0,
    });
    const hostView = (await api(app, 'GET', live('/polls'), token.i)).json()[0];
    expect(hostView).toMatchObject({ results: [1, 1], totalVotes: 2 });

    expect((await api(app, 'POST', live(`/polls/${pollId}/close`), token.l)).statusCode).toBe(403);
    const closed = await api(app, 'POST', live(`/polls/${pollId}/close`), token.i);
    expect(closed.json()).toMatchObject({ status: 'CLOSED', results: [1, 1], totalVotes: 2 });
    expect(fake().sent).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ type: 'closed', results: [1, 1] }),
      }),
    );

    expect((await vote('m', 0)).statusCode).toBe(409); // closed
    expect((await api(app, 'GET', live('/polls'), token.l)).json()[0]).toMatchObject({
      results: [1, 1],
      totalVotes: 2,
    });
    expect((await api(app, 'POST', live(`/polls/${pollId}/close`), token.i)).statusCode).toBe(409);
  });
});
