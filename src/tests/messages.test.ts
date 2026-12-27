import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

type Message = { id: string; mine: boolean; body: string | null; deleted: boolean; read: boolean };
type Conversation = {
  id: string;
  unreadCount: number;
  blockedByMe: boolean;
  other: { userId: string; name: string } | null;
  lastMessage: { body: string | null } | null;
};

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'i', 'l', 'm', 'n', 'o'] as const;
type Name = (typeof NAMES)[number];

describe('direct messages', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = Object.fromEntries(NAMES.map((n) => [n, `${n}-${run}@example.com`])) as Record<
    Name,
    string
  >;
  const token = {} as Record<Name, string>;
  const id = {} as Record<Name, string>;
  let orgId = '';
  let convId = '';
  const org = () => `/orgs/${orgId}`;

  const start = (bearer: string, userId: string, body: string, extra: object = {}) =>
    api(app, 'POST', `${org()}/conversations`, bearer, { userId, body, ...extra });
  const send = (bearer: string, conversation: string, body: string, extra: object = {}) =>
    api(app, 'POST', `${org()}/conversations/${conversation}/messages`, bearer, { body, ...extra });
  const unread = async (bearer: string) =>
    (await api(app, 'GET', `${org()}/me/messages/unread-count`, bearer)).json().count as number;
  const conversations = async (bearer: string) =>
    (await api(app, 'GET', `${org()}/conversations`, bearer)).json().items as Conversation[];
  const messagesOf = async (bearer: string, conversation = convId) =>
    (await api(app, 'GET', `${org()}/conversations/${conversation}/messages`, bearer)).json()
      .items as Message[];
  const setting = (set: object) => api(app, 'PATCH', `${org()}/settings`, token.a, { set });
  const notificationsFor = (userId: string) =>
    app.prisma.notification.findMany({ where: { userId, type: 'message.new' } });
  const settle = <T>(check: () => Promise<T | false | undefined>) =>
    waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return check();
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
    const roles = { i: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER', n: 'LEARNER' } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }

    const courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Chat Course',
        slug: `chat-${run}`,
      })
    ).json().id;
    await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
    await api(app, 'PUT', `${org()}/courses/${courseId}/instructors`, token.a, {
      userIds: [id.i, id.a],
    });
    for (const name of ['l', 'n'] as const) {
      await api(app, 'POST', `${org()}/courses/${courseId}/enroll`, token[name]);
    }
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('decides who may start a conversation', async () => {
    expect((await start(token.l, id.l, 'x')).statusCode).toBe(400);
    expect((await start(token.l, randomUUID(), 'x')).statusCode).toBe(404);
    expect((await start(token.l, id.i, '   ')).statusCode).toBe(400);

    // Not in any course of this instructor, and learners can't message each other
    const stranger = await start(token.m, id.i, 'x');
    expect(stranger.statusCode).toBe(403);
    expect(stranger.json().error.code).toBe('MESSAGING_NOT_ALLOWED');
    expect((await start(token.l, id.n, 'x')).statusCode).toBe(403);

    // A learner of the instructor's course, an administrator, and the instructor writing first
    const first = await start(token.l, id.i, 'Hi, I have a question', { clientId: 'c-1' });
    expect(first.statusCode).toBe(201);
    convId = first.json().conversation.id;
    expect((await start(token.a, id.m, 'Welcome!')).statusCode).toBe(201);
    expect((await start(token.i, id.n, 'Hello n')).statusCode).toBe(201);

    // Learner-to-learner only when the organization allows it
    expect((await setting({ messaging: { learnerToLearner: true } })).statusCode).toBe(200);
    expect((await start(token.l, id.n, 'Hi n!')).statusCode).toBe(201);
    await setting({ messaging: { learnerToLearner: false } });

    // Sending the same clientId again creates nothing new
    const again = await start(token.l, id.i, 'Hi, I have a question', { clientId: 'c-1' });
    expect(again.statusCode).toBe(200);
    expect(again.json().message.id).toBe(first.json().message.id);
    expect(again.json().conversation.id).toBe(convId);
    expect((await messagesOf(token.l)).map((m) => m.body)).toEqual(['Hi, I have a question']);

    expect((await api(app, 'GET', `${org()}/conversations`, token.o)).statusCode).toBe(404);
  });

  it('keeps counts and read receipts', async () => {
    expect(await unread(token.i)).toBe(1);

    const reply = await send(token.i, convId, 'Reply from instructor');
    expect(reply.statusCode).toBe(201);
    expect(await unread(token.i)).toBe(0); // answering counts as having read

    const mine = (await conversations(token.l)).find((c) => c.id === convId);
    expect(mine).toMatchObject({
      unreadCount: 1,
      other: { userId: id.i, name: 'i' },
      lastMessage: { body: 'Reply from instructor' },
    });
    expect(await unread(token.l)).toBe(1);

    const asLearner = await messagesOf(token.l);
    expect(asLearner.map((m) => m.body)).toEqual([
      'Reply from instructor',
      'Hi, I have a question',
    ]);
    expect(asLearner[1]).toMatchObject({ mine: true, read: true }); // the instructor has answered it
    expect(asLearner[0]).toMatchObject({ mine: false });
    expect((await messagesOf(token.i))[0]).toMatchObject({ mine: true, read: false });

    expect(
      (await api(app, 'POST', `${org()}/conversations/${convId}/read`, token.l)).statusCode,
    ).toBe(204);
    expect(await unread(token.l)).toBe(0);
    expect((await messagesOf(token.i))[0]?.read).toBe(true);

    // Only the two people in a conversation can see it
    expect(
      (await api(app, 'GET', `${org()}/conversations/${convId}/messages`, token.m)).statusCode,
    ).toBe(404);
    expect((await send(token.n, convId, 'let me in')).statusCode).toBe(404);
  });

  it('retries a send safely', async () => {
    const first = await send(token.l, convId, 'Thanks!', { clientId: 'c-2' });
    const second = await send(token.l, convId, 'Thanks!', { clientId: 'c-2' });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect((await messagesOf(token.l)).filter((m) => m.body === 'Thanks!')).toHaveLength(1);
    await api(app, 'POST', `${org()}/conversations/${convId}/read`, token.i);
  });

  it('notifies once per unread streak', async () => {
    const count = async () =>
      (await notificationsFor(id.l)).filter((n) => n.link?.endsWith(convId)).length;
    await settle(async () => (await count()) >= 1);
    const baseline = await count();

    // Two messages in a row: only the first one notifies
    await send(token.i, convId, 'First of two');
    await send(token.i, convId, 'Second of two');
    await settle(async () => (await count()) === baseline + 1);
    await settle(async () => true);
    expect(await count()).toBe(baseline + 1);

    // After reading, the next message starts a new streak
    await api(app, 'POST', `${org()}/conversations/${convId}/read`, token.l);
    await send(token.i, convId, 'A new streak');
    await settle(async () => (await count()) === baseline + 2);
  });

  it('pushes messages, typing and read receipts in real time', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const openStream = async (bearer: string) => {
      const controller = new AbortController();
      const res = await fetch(`${origin}/api/v1/notifications/stream`, {
        headers: { authorization: `Bearer ${bearer}` },
        signal: controller.signal,
      });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      return {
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
        },
        close: () => controller.abort(),
      };
    };

    const learner = await openStream(token.l);
    const instructor = await openStream(token.i);

    await send(token.i, convId, 'Live message');
    await learner.until('event: message');
    await learner.until('Live message');
    await instructor.until('Live message'); // the sender's own devices are kept in sync too

    expect(
      (await api(app, 'POST', `${org()}/conversations/${convId}/typing`, token.l)).statusCode,
    ).toBe(204);
    await instructor.until('event: typing');

    await api(app, 'POST', `${org()}/conversations/${convId}/read`, token.l);
    await instructor.until('event: read');

    learner.close();
    instructor.close();
  });

  it('deletes only your own messages', async () => {
    const live = (await messagesOf(token.i)).find((m) => m.body === 'Live message');
    const url = `${org()}/conversations/${convId}/messages/${live?.id}`;

    expect((await api(app, 'DELETE', url, token.l)).statusCode).toBe(403);
    expect((await api(app, 'DELETE', url, token.i)).statusCode).toBe(204);

    const seen = (await messagesOf(token.l)).find((m) => m.id === live?.id);
    expect(seen).toMatchObject({ deleted: true, body: null });
    expect(
      (
        await api(
          app,
          'DELETE',
          `${org()}/conversations/${convId}/messages/${randomUUID()}`,
          token.i,
        )
      ).statusCode,
    ).toBe(404);
  });

  it('blocks messages in both directions', async () => {
    expect((await api(app, 'PUT', `${org()}/me/blocks/${id.l}`, token.l)).statusCode).toBe(400);
    expect((await api(app, 'PUT', `${org()}/me/blocks/${id.i}`, token.l)).statusCode).toBe(204);
    expect((await api(app, 'PUT', `${org()}/me/blocks/${id.i}`, token.l)).statusCode).toBe(204); // harmless

    const blocked = await send(token.i, convId, 'Are you there?');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('MESSAGING_BLOCKED');
    expect((await send(token.l, convId, 'I blocked you')).statusCode).toBe(403);
    expect((await start(token.i, id.l, 'x')).statusCode).toBe(403);

    expect((await conversations(token.l)).find((c) => c.id === convId)?.blockedByMe).toBe(true);
    const list = (await api(app, 'GET', `${org()}/me/blocks`, token.l)).json();
    expect(list.map((b: { userId: string }) => b.userId)).toEqual([id.i]);

    expect((await api(app, 'DELETE', `${org()}/me/blocks/${id.i}`, token.l)).statusCode).toBe(204);
    expect((await send(token.i, convId, 'Welcome back')).statusCode).toBe(201);
  });

  it('lets administrators review reports without reading conversations', async () => {
    const reported = (await messagesOf(token.l)).find((m) => !m.mine && !m.deleted);
    const reportUrl = `${org()}/conversations/${convId}/messages/${reported?.id}/report`;
    const report = (bearer: string, body: object = { reason: 'HARASSMENT', details: 'rude' }) =>
      api(app, 'POST', reportUrl, bearer, body);

    expect((await report(token.l)).statusCode).toBe(204);
    expect((await report(token.l)).statusCode).toBe(204); // counts once
    expect((await report(token.i)).statusCode).toBe(400); // your own message
    expect((await report(token.m)).statusCode).toBe(404); // not in the conversation

    const reports = `${org()}/message-reports`;
    expect((await api(app, 'GET', reports, token.i)).statusCode).toBe(403);
    expect((await api(app, 'GET', reports, token.l)).statusCode).toBe(403);

    const queue = (await api(app, 'GET', reports, token.a)).json().items as {
      id: string;
      reason: string;
      reporter: { name: string };
      message: { body: string; senderName: string };
      context: { body: string }[];
    }[];
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      reason: 'HARASSMENT',
      reporter: { name: 'l' },
      message: { senderName: 'i' },
    });
    // The reported message and the ones before it, nothing more
    expect(queue[0]?.context.length).toBeGreaterThanOrEqual(2);
    expect(queue[0]?.context.length).toBeLessThanOrEqual(6);
    expect(queue[0]?.context.at(-1)?.body).toBe(queue[0]?.message.body);

    // Administrators are told
    await settle(
      async () =>
        (
          await app.prisma.notification.findMany({
            where: { userId: id.a, type: 'message.report' },
          })
        )[0],
    );

    // Upholding with a restriction stops the sender until it's lifted
    const reportId = queue[0]?.id ?? '';
    const resolve = (bearer: string, body: object) =>
      api(app, 'POST', `${reports}/${reportId}/resolve`, bearer, body);
    expect((await resolve(token.i, { action: 'UPHOLD' })).statusCode).toBe(403);
    expect(
      (await resolve(token.a, { action: 'UPHOLD', restrictSender: true, note: 'Warned' }))
        .statusCode,
    ).toBe(204);
    expect((await resolve(token.a, { action: 'DISMISS' })).statusCode).toBe(409);

    const restricted = await send(token.i, convId, 'Still here');
    expect(restricted.statusCode).toBe(403);
    expect(restricted.json().error.code).toBe('MESSAGING_RESTRICTED');
    expect((await send(token.l, convId, 'I can still write')).statusCode).toBe(201);

    const lift = (restricted_: boolean) =>
      api(app, 'PUT', `${org()}/members/${id.i}/messaging`, token.a, { restricted: restricted_ });
    expect((await lift(false)).statusCode).toBe(204);
    expect((await send(token.i, convId, 'Back again')).statusCode).toBe(201);

    const handled = (await api(app, 'GET', `${reports}?status=RESOLVED`, token.a)).json().items;
    expect(handled).toHaveLength(1);
  });

  it('can be switched off for the whole organization', async () => {
    await setting({ messaging: { enabled: false } });
    const off = await send(token.l, convId, 'Anyone there?');
    expect(off.statusCode).toBe(403);
    expect(off.json().error.code).toBe('MESSAGING_DISABLED');
    expect((await start(token.a, id.m, 'x')).statusCode).toBe(403);

    await api(app, 'PATCH', `${org()}/settings`, token.a, { reset: ['messaging.enabled'] });
    expect((await send(token.l, convId, 'We are back')).statusCode).toBe(201);
  });
});
