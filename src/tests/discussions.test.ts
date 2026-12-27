import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

type Post = {
  id: string;
  threadId: string;
  parentId: string | null;
  depth: number;
  body: string | null;
  deleted: boolean;
  hidden: boolean;
  replyCount: number;
  editedAt: string | null;
  mentions: { userId: string; name: string }[];
  reactions: { reaction: string; count: number; mine: boolean }[];
};
type Thread = { id: string; snippet: string | null; pinned: boolean; locked: boolean };

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'i', 'j', 'l', 'm', 'n', 'p', 'o'] as const;
type Name = (typeof NAMES)[number];

describe('discussions', () => {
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
  let threadId = '';
  let openingId = '';
  let reply1 = '';
  let reply2 = '';
  let reply3 = '';
  let otherThreadId = '';
  let otherOpening = '';

  const org = () => `/orgs/${orgId}`;
  const course = () => `${org()}/courses/${courseId}`;
  const reply = (bearer: string, thread: string, body: object) =>
    api(app, 'POST', `${org()}/threads/${thread}/posts`, bearer, body);
  const repliesOf = async (bearer: string, postId: string) =>
    (await api(app, 'GET', `${org()}/posts/${postId}/replies`, bearer)).json().items as Post[];
  const rootsOf = async (bearer: string, thread: string) =>
    (await api(app, 'GET', `${org()}/threads/${thread}/posts`, bearer)).json().items as Post[];
  const notificationsFor = (userId: string) =>
    app.prisma.notification.findMany({ where: { userId } });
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
    const roles = {
      i: 'INSTRUCTOR',
      j: 'INSTRUCTOR',
      l: 'LEARNER',
      m: 'LEARNER',
      n: 'LEARNER',
      p: 'LEARNER',
    } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }

    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Talk Course',
        slug: `talk-${run}`,
      })
    ).json().id;
    const section = await api(app, 'POST', `${course()}/sections`, token.a, { title: 'S1' });
    lessonId = (
      await api(app, 'POST', `${course()}/sections/${section.json().id}/lessons`, token.a, {
        type: 'TEXT',
        title: 'Closures',
        content: 'Content',
      })
    ).json().id;
    await api(app, 'PATCH', `${course()}/status`, token.a, { status: 'PUBLISHED' });
    await api(app, 'PUT', `${course()}/instructors`, token.a, { userIds: [id.i, id.a] });
    for (const name of ['l', 'm', 'p'] as const) {
      expect((await api(app, 'POST', `${course()}/enroll`, token[name])).statusCode).toBe(201);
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

  it('starts threads and nests replies two levels deep', async () => {
    const created = await api(app, 'POST', `${course()}/threads`, token.l, {
      title: 'How do closures work?',
      body: 'I am confused about closures.',
    });
    expect(created.statusCode).toBe(201);
    threadId = created.json().thread.id;
    openingId = created.json().post.id;
    expect(created.json().thread).toMatchObject({ replyCount: 0, pinned: false, mine: true });
    expect(created.json().post).toMatchObject({ depth: 0, parentId: null });

    const blocked = await api(app, 'POST', `${course()}/threads`, token.n, {
      title: 'Hello there',
      body: 'Hi',
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('NOT_ENROLLED');

    const list = (await api(app, 'GET', `${course()}/threads`, token.m)).json() as {
      pinned: Thread[];
      items: Thread[];
    };
    expect(list.items[0]).toMatchObject({ id: threadId, snippet: 'I am confused about closures.' });

    const r1 = await reply(token.m, threadId, { body: 'Think of a backpack.' });
    expect(r1.json()).toMatchObject({ depth: 1, parentId: openingId });
    reply1 = r1.json().id;
    const r2 = await reply(token.l, threadId, { body: 'Nice, thanks!', parentId: reply1 });
    expect(r2.json()).toMatchObject({ depth: 2, parentId: reply1 });
    reply2 = r2.json().id;
    // Replying to a second-level reply puts the new post beside it
    const r3 = await reply(token.m, threadId, { body: 'You are welcome.', parentId: reply2 });
    expect(r3.json()).toMatchObject({ depth: 2, parentId: reply1 });
    reply3 = r3.json().id;

    const detail = (await api(app, 'GET', `${org()}/threads/${threadId}`, token.p)).json();
    expect(detail.thread.replyCount).toBe(3);
    expect(detail.post.id).toBe(openingId);

    const roots = await rootsOf(token.p, threadId);
    expect(roots.map((p) => p.id)).toEqual([openingId]);
    expect(roots[0]?.replyCount).toBe(1);
    const firstLevel = await repliesOf(token.p, openingId);
    expect(firstLevel.map((p) => p.id)).toEqual([reply1]);
    expect(firstLevel[0]?.replyCount).toBe(2);
    expect((await repliesOf(token.p, reply1)).map((p) => p.id)).toEqual([reply2, reply3]);
  });

  it('rejects bad replies and mentions of people outside the course', async () => {
    const other = await api(app, 'POST', `${course()}/threads`, token.m, {
      title: 'Another thread',
      body: 'Something else.',
    });
    otherThreadId = other.json().thread.id;
    otherOpening = other.json().post.id;

    expect((await reply(token.l, threadId, { body: '   ' })).statusCode).toBe(400);
    expect((await reply(token.l, threadId, { body: 'x', parentId: randomUUID() })).statusCode).toBe(
      404,
    );
    // A parent from a different thread doesn't count
    expect((await reply(token.l, threadId, { body: 'x', parentId: otherOpening })).statusCode).toBe(
      404,
    );
    expect((await reply(token.l, threadId, { body: 'Hi @n', mentions: [id.n] })).statusCode).toBe(
      400,
    );
    const tooMany = Array.from({ length: 11 }, () => randomUUID());
    expect((await reply(token.l, threadId, { body: 'x', mentions: tooMany })).statusCode).toBe(400);

    // Nothing was created by the failed attempts
    expect(
      (await api(app, 'GET', `${org()}/threads/${threadId}`, token.l)).json().thread.replyCount,
    ).toBe(3);
  });

  it('supports reactions', async () => {
    const react = (
      bearer: string,
      postId: string,
      reaction: string,
      method: 'PUT' | 'DELETE' = 'PUT',
    ) => api(app, method, `${org()}/posts/${postId}/reactions/${reaction}`, bearer);

    expect((await react(token.m, openingId, 'like')).statusCode).toBe(204);
    expect((await react(token.m, openingId, 'like')).statusCode).toBe(204); // twice is fine
    expect((await react(token.p, openingId, 'like')).statusCode).toBe(204);
    expect((await react(token.p, openingId, 'insightful')).statusCode).toBe(204);
    expect((await react(token.m, openingId, 'angry')).statusCode).toBe(400);

    const asLearner = (await rootsOf(token.l, threadId))[0];
    expect(asLearner?.reactions).toContainEqual({ reaction: 'like', count: 2, mine: false });
    const asMember = (await rootsOf(token.m, threadId))[0];
    expect(asMember?.reactions).toContainEqual({ reaction: 'like', count: 2, mine: true });

    expect((await react(token.m, openingId, 'like', 'DELETE')).statusCode).toBe(204);
    const after = (await rootsOf(token.m, threadId))[0];
    expect(after?.reactions).toContainEqual({ reaction: 'like', count: 1, mine: false });
  });

  it('notifies the right people exactly once', async () => {
    // The instructor hears about a new discussion
    const newThread = await settle(async () =>
      (await notificationsFor(id.i)).find((n) => n.type === 'discussion.new_thread'),
    );
    expect(newThread.title).toContain('started a discussion');

    // A reply notifies the person replied to
    const told = await settle(async () =>
      (await notificationsFor(id.l)).find(
        (n) => n.type === 'discussion.reply' && n.link?.includes(reply1),
      ),
    );
    expect(told.title).toContain('replied to you');
    await settle(async () =>
      (await notificationsFor(id.m)).find(
        (n) => n.type === 'discussion.reply' && n.link?.includes(reply2),
      ),
    );

    // Replying to and mentioning the same person produces one notification: the mention
    const both = await reply(token.l, threadId, {
      body: 'Mentioning you directly',
      parentId: reply1,
      mentions: [id.m],
    });
    const bothId = both.json().id as string;
    const mention = await settle(async () =>
      (await notificationsFor(id.m)).find((n) => n.link?.includes(`#post-${bothId}`)),
    );
    expect(mention.type).toBe('discussion.mention');
    expect((await notificationsFor(id.m)).filter((n) => n.link?.includes(bothId))).toHaveLength(1);
    // Nobody is notified about their own post
    expect((await notificationsFor(id.l)).filter((n) => n.link?.includes(bothId))).toHaveLength(0);
  });

  it('edits only your own posts, and notifies only newly mentioned people', async () => {
    const edit = (bearer: string, postId: string, body: object) =>
      api(app, 'PATCH', `${org()}/posts/${postId}`, bearer, body);

    const edited = await edit(token.l, openingId, {
      body: 'I am confused about closures. Can @i help?',
      mentions: [id.i],
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().editedAt).not.toBeNull();
    expect(edited.json().mentions).toEqual([{ userId: id.i, name: 'i' }]);

    expect((await edit(token.m, openingId, { body: 'hijacked' })).statusCode).toBe(403);

    const mentioned = await settle(async () =>
      (await notificationsFor(id.i)).find(
        (n) => n.type === 'discussion.mention' && n.link?.includes(openingId),
      ),
    );
    expect(mentioned.title).toContain('mentioned you');

    // Editing again with the same mention doesn't notify a second time
    await edit(token.l, openingId, { body: 'Still stuck, @i.', mentions: [id.i] });
    await settle(async () => true);
    const count = (await notificationsFor(id.i)).filter(
      (n) => n.type === 'discussion.mention' && n.link?.includes(openingId),
    );
    expect(count).toHaveLength(1);
  });

  it('gives every lesson its own comment thread', async () => {
    const url = `${course()}/lessons/${lessonId}/comments`;
    expect((await api(app, 'GET', url, token.l)).json()).toEqual({
      threadId: null,
      items: [],
      nextCursor: null,
    });

    const c1 = await api(app, 'POST', url, token.l, { body: 'Is this on the exam?' });
    expect(c1.statusCode).toBe(201);
    expect(c1.json().depth).toBe(0);
    const c2 = await api(app, 'POST', url, token.m, { body: 'Good question.' });
    expect(c2.json().threadId).toBe(c1.json().threadId);

    const listed = (await api(app, 'GET', url, token.p)).json();
    expect(listed.threadId).toBe(c1.json().threadId);
    expect(listed.items.map((p: Post) => p.id)).toEqual([c2.json().id, c1.json().id]); // newest first

    expect((await api(app, 'GET', url, token.n)).statusCode).toBe(403);
    expect((await api(app, 'POST', url, token.n, { body: 'let me in' })).statusCode).toBe(403);

    // Replies to comments use the ordinary reply endpoint
    const answer = await reply(token.i, listed.threadId, { body: 'Yes.', parentId: c1.json().id });
    expect(answer.json()).toMatchObject({ depth: 1, parentId: c1.json().id });
  });

  it('deletes posts softly and lets moderators hide them', async () => {
    expect((await api(app, 'DELETE', `${org()}/posts/${reply2}`, token.m)).statusCode).toBe(403);
    expect((await api(app, 'DELETE', `${org()}/posts/${reply2}`, token.l)).statusCode).toBe(204);
    const placeholder = (await repliesOf(token.p, reply1)).find((p) => p.id === reply2);
    expect(placeholder).toMatchObject({ deleted: true, body: null });
    expect((await reply(token.p, threadId, { body: 'x', parentId: reply2 })).statusCode).toBe(409);

    const hide = (bearer: string) => api(app, 'POST', `${org()}/posts/${reply1}/hide`, bearer);
    expect((await hide(token.l)).statusCode).toBe(403);
    // Instructor j teaches nothing here, so isn't a moderator of this course
    expect((await hide(token.j)).statusCode).toBe(403);
    expect((await hide(token.i)).statusCode).toBe(204);

    const asLearner = (await repliesOf(token.l, openingId)).find((p) => p.id === reply1);
    expect(asLearner).toMatchObject({ hidden: true, body: null });
    const asModerator = (await repliesOf(token.i, openingId)).find((p) => p.id === reply1);
    expect(asModerator).toMatchObject({ hidden: true, body: 'Think of a backpack.' });

    expect((await api(app, 'POST', `${org()}/posts/${reply1}/unhide`, token.i)).statusCode).toBe(
      204,
    );
    expect((await repliesOf(token.l, openingId)).find((p) => p.id === reply1)?.hidden).toBe(false);

    // Deleting the opening post removes the whole thread
    expect((await api(app, 'DELETE', `${org()}/posts/${otherOpening}`, token.m)).statusCode).toBe(
      204,
    );
    const list = (await api(app, 'GET', `${course()}/threads`, token.l)).json() as {
      items: Thread[];
    };
    expect(list.items.map((t) => t.id)).not.toContain(otherThreadId);
  });

  it('hides a post after three reports, and restores it if they are dismissed', async () => {
    const report = (bearer: string, postId: string, body: object = { reason: 'SPAM' }) =>
      api(app, 'POST', `${org()}/posts/${postId}/report`, bearer, body);
    const hidden = async () =>
      (await repliesOf(token.l, openingId)).find((p) => p.id === reply1)?.hidden;

    expect((await report(token.m, reply1)).statusCode).toBe(400); // your own post
    expect((await report(token.n, reply1)).statusCode).toBe(403); // not in the course
    expect(
      (await report(token.l, reply1, { reason: 'SPAM', details: 'advertising' })).statusCode,
    ).toBe(204);
    expect((await report(token.l, reply1)).statusCode).toBe(204); // counts once
    expect((await report(token.p, reply1, { reason: 'HARASSMENT' })).statusCode).toBe(204);
    expect(await hidden()).toBe(false);
    expect((await report(token.a, reply1, { reason: 'OTHER' })).statusCode).toBe(204);
    expect(await hidden()).toBe(true); // the third report hides it

    // Moderators are told, and only they see the queue
    const told = await settle(async () =>
      (await notificationsFor(id.i)).find((n) => n.type === 'discussion.report'),
    );
    expect(told.body).toContain('Reason:');
    const queueUrl = `${course()}/moderation/reports`;
    expect((await api(app, 'GET', queueUrl, token.l)).statusCode).toBe(403);
    expect((await api(app, 'GET', queueUrl, token.j)).statusCode).toBe(403);
    const queue = (await api(app, 'GET', queueUrl, token.i)).json().items as {
      id: string;
      post: { id: string };
    }[];
    expect(queue).toHaveLength(3);

    // Dismissing all of them restores the post
    const resolve = (reportId: string, action: string) =>
      api(app, 'POST', `${queueUrl}/${reportId}/resolve`, token.i, { action });
    expect((await resolve(queue[0]?.id ?? '', 'DISMISS')).statusCode).toBe(204);
    expect((await resolve(queue[1]?.id ?? '', 'DISMISS')).statusCode).toBe(204);
    expect(await hidden()).toBe(true);
    expect((await resolve(queue[2]?.id ?? '', 'DISMISS')).statusCode).toBe(204);
    expect(await hidden()).toBe(false);
    expect((await resolve(queue[2]?.id ?? '', 'DISMISS')).statusCode).toBe(409); // already handled

    // A decision to hide sticks, and closes every report on that post
    const spam = (await reply(token.m, threadId, { body: 'Buy my course!' })).json().id as string;
    await report(token.l, spam);
    await report(token.p, spam);
    const spamReport = (
      (await api(app, 'GET', queueUrl, token.i)).json().items as {
        id: string;
        post: { id: string };
      }[]
    ).find((r) => r.post.id === spam);
    expect((await resolve(spamReport?.id ?? '', 'HIDE')).statusCode).toBe(204);
    const seen = (await repliesOf(token.l, openingId)).find((p) => p.id === spam);
    expect(seen).toMatchObject({ hidden: true, body: null });
    const resolved = (await api(app, 'GET', `${queueUrl}?status=RESOLVED`, token.i)).json()
      .items as { post: { id: string } }[];
    expect(resolved.filter((r) => r.post.id === spam)).toHaveLength(2);
  });

  it('lets moderators pin and lock threads', async () => {
    const moderate = (bearer: string, body: object) =>
      api(app, 'PUT', `${org()}/threads/${threadId}/moderation`, bearer, body);

    expect((await moderate(token.l, { pinned: true })).statusCode).toBe(403);
    expect((await moderate(token.i, { pinned: true, locked: true })).statusCode).toBe(204);

    const list = (await api(app, 'GET', `${course()}/threads`, token.m)).json() as {
      pinned: Thread[];
    };
    expect(list.pinned.map((t) => t.id)).toEqual([threadId]);
    expect(list.pinned[0]?.locked).toBe(true);

    const locked = await reply(token.l, threadId, { body: 'One more thing' });
    expect(locked.statusCode).toBe(403);
    expect(locked.json().error.code).toBe('THREAD_LOCKED');
    expect((await reply(token.i, threadId, { body: 'Closing this one.' })).statusCode).toBe(201);

    expect((await moderate(token.i, { locked: false })).statusCode).toBe(204);
    expect((await reply(token.l, threadId, { body: 'Thanks!' })).statusCode).toBe(201);
  });

  it('suggests course participants for @mentions', async () => {
    const search = async (q: string, bearer = token.l) =>
      (await api(app, 'GET', `${course()}/participants?q=${q}`, bearer)).json() as {
        userId: string;
      }[];
    expect((await search('m')).map((p) => p.userId)).toEqual([id.m]);
    expect((await search('i')).map((p) => p.userId)).toEqual([id.i]); // instructors too
    expect(await search('n')).toEqual([]); // not enrolled
    expect((await api(app, 'GET', `${course()}/participants?q=m`, token.n)).statusCode).toBe(403);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${course()}/threads`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/threads/${threadId}`, token.o)).statusCode).toBe(404);
  });
});
