import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { awardGamification } from '../jobs/handlers/award-gamification.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { api, registerUser, waitFor, type App } from './helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'l', 'm', 'o'] as const;
type Name = (typeof NAMES)[number];

describe('gamification', () => {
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

  const org = () => `/orgs/${orgId}`;
  const sweep = () => awardGamification({ prisma: app.prisma, log: quietLog });

  beforeAll(async () => {
    app = await buildApp();
    for (const name of NAMES) {
      const user = await registerUser(app, emails[name], name);
      token[name] = user.accessToken;
      id[name] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    for (const name of ['l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[name], role: 'LEARNER' });
    }

    const base = `${org()}/courses`;
    courseId = (await api(app, 'POST', base, token.a, { title: 'Course', slug: `c-${run}` })).json()
      .id;
    const section = await api(app, 'POST', `${base}/${courseId}/sections`, token.a, {
      title: 'S1',
    });
    const lessons: string[] = [];
    for (const title of ['One', 'Two']) {
      const lesson = await api(
        app,
        'POST',
        `${base}/${courseId}/sections/${section.json().id}/lessons`,
        token.a,
        {
          type: 'TEXT',
          title,
          content: 'x',
        },
      );
      lessons.push(lesson.json().id as string);
    }
    await api(app, 'PATCH', `${base}/${courseId}/status`, token.a, { status: 'PUBLISHED' });
    for (const name of ['l', 'm'] as const)
      await api(app, 'POST', `${base}/${courseId}/enroll`, token[name]);

    // L finishes the course; M completes one lesson
    for (const lesson of lessons) {
      await api(app, 'PUT', `${base}/${courseId}/lessons/${lesson}/progress`, token.l, {
        completed: true,
      });
    }
    await api(app, 'PUT', `${base}/${courseId}/lessons/${lessons[0]}/progress`, token.m, {
      completed: true,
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

  it('awards XP, levels and badges from learning activity', async () => {
    await sweep();
    const me = (await api(app, 'GET', `${org()}/me/gamification`, token.l)).json();
    expect(me).toMatchObject({ xp: 130, level: 2 });
    const earned = me.badges
      .filter((b: { earnedAt: string | null }) => b.earnedAt)
      .map((b: { id: string }) => b.id)
      .sort();
    expect(earned).toEqual(['first-steps', 'graduate']);

    const m = (await api(app, 'GET', `${org()}/me/gamification`, token.m)).json();
    expect(m).toMatchObject({ xp: 20, level: 1 });
  });

  it('never pays twice', async () => {
    await sweep();
    await awardGamification({ prisma: app.prisma, log: quietLog }, { sinceHours: 24 * 365 });
    const me = (await api(app, 'GET', `${org()}/me/gamification`, token.l)).json();
    expect(me.xp).toBe(130);
  });

  it('notifies a learner when a badge is earned', async () => {
    const notice = await waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return app.prisma.notification.findFirst({ where: { userId: id.l, type: 'badge.earned' } });
    });
    expect(notice.title).toMatch(/^Badge earned:/);
  });

  it('ranks learners and respects privacy', async () => {
    const board = async (bearer: string, query = '') =>
      (await api(app, 'GET', `${org()}/leaderboard?period=all${query}`, bearer)).json().entries as {
        name: string;
        xp: number;
        rank: number;
        isMe: boolean;
      }[];

    let entries = await board(token.m);
    expect(entries.map((e) => [e.name, e.xp, e.rank])).toEqual([
      ['l', 130, 1],
      ['m', 20, 2],
    ]);
    expect(entries.find((e) => e.isMe)?.name).toBe('m');

    entries = await board(token.l, `&scope=course&id=${courseId}`);
    expect(entries.map((e) => e.name)).toEqual(['l', 'm']);

    await api(app, 'PUT', `${org()}/me/gamification/privacy`, token.l, {
      showOnLeaderboards: false,
    });
    entries = await board(token.m);
    expect(entries.map((e) => e.name)).toEqual(['m']);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/me/gamification`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/leaderboard`, token.o)).statusCode).toBe(404);
  });
});
