import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { withTenant } from '../shared/db/tenant.js';
import { api, registerUser, type App } from './helpers.js';

type Next = { lessonId: string; positionSeconds: number } | null;

describe('learner tools', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    l: `l-${run}@example.com`, // enrolled learner
    m: `m-${run}@example.com`, // member who isn't enrolled
    o: `o-${run}@example.com`, // outsider
  };
  const token = { a: '', l: '', m: '', o: '' };
  const id = { a: '', l: '', m: '', o: '' };
  let orgId = '';
  let courseId = '';
  let base = '';
  const lessons: string[] = [];
  const org = () => `/orgs/${orgId}`;
  const lessonUrl = (lessonId: string, path = '') => `${base}/lessons/${lessonId}${path}`;
  const position = (
    bearer: string,
    lessonId: string,
    positionSeconds: number,
    activeSeconds?: number,
  ) =>
    api(app, 'PUT', lessonUrl(lessonId, '/position'), bearer, { positionSeconds, activeSeconds });

  beforeAll(async () => {
    app = await buildApp();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      const user = await registerUser(app, emails[key], key);
      token[key] = user.accessToken;
      id[key] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    for (const key of ['l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[key], role: 'LEARNER' });
    }

    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Learner Tools Course',
        slug: `tools-${run}`,
      })
    ).json().id;
    base = `${org()}/courses/${courseId}`;
    const sectionId = (await api(app, 'POST', `${base}/sections`, token.a, { title: 'S1' })).json()
      .id;
    for (const title of ['Lesson one', 'Lesson two', 'Lesson three']) {
      const created = await api(app, 'POST', `${base}/sections/${sectionId}/lessons`, token.a, {
        type: 'TEXT',
        title,
        content: `${title} content`,
      });
      lessons.push(created.json().id);
    }
    await api(app, 'PATCH', `${base}/status`, token.a, { status: 'PUBLISHED' });
    expect((await api(app, 'POST', `${base}/enroll`, token.l)).statusCode).toBe(201);
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('remembers the resume position and counts visits', async () => {
    const first = await api(app, 'POST', lessonUrl(lessons[0] ?? '', '/view'), token.l);
    expect(first.json()).toEqual({ positionSeconds: 0, tracked: true });

    expect((await position(token.l, lessons[0] ?? '', 95, 30)).statusCode).toBe(204);

    const second = await api(app, 'POST', lessonUrl(lessons[0] ?? '', '/view'), token.l);
    expect(second.json().positionSeconds).toBe(95);

    const row = await withTenant(app.prisma, orgId, (db) =>
      db.lessonActivity.findFirstOrThrow({ where: { userId: id.l, lessonId: lessons[0] } }),
    );
    expect(row.viewCount).toBe(2);
  });

  it('does not track people who are not enrolled', async () => {
    const view = await api(app, 'POST', lessonUrl(lessons[0] ?? '', '/view'), token.m);
    expect(view.json()).toEqual({ positionSeconds: 0, tracked: false });
    expect((await position(token.m, lessons[0] ?? '', 50, 30)).statusCode).toBe(204);
    // Staff previews aren't tracked either
    expect((await position(token.a, lessons[0] ?? '', 50, 30)).statusCode).toBe(204);

    const rows = await withTenant(app.prisma, orgId, (db) =>
      db.lessonActivity.findMany({ where: { userId: { in: [id.m, id.a] } } }),
    );
    expect(rows).toHaveLength(0);
  });

  it('credits only plausible active time', async () => {
    // The first report was credited 30s. Claiming another 60s a moment later earns almost nothing.
    expect((await position(token.l, lessons[0] ?? '', 96, 60)).statusCode).toBe(204);

    const row = await withTenant(app.prisma, orgId, (db) =>
      db.lessonActivity.findFirstOrThrow({ where: { userId: id.l, lessonId: lessons[0] } }),
    );
    expect(row.timeSpentSeconds).toBeGreaterThanOrEqual(30);
    expect(row.timeSpentSeconds).toBeLessThanOrEqual(40);

    expect(
      (
        await api(app, 'PUT', lessonUrl(lessons[0] ?? '', '/position'), token.l, {
          positionSeconds: -5,
        })
      ).statusCode,
    ).toBe(400);
  });

  it('lists recent lessons and the next lesson to continue with', async () => {
    await api(app, 'POST', lessonUrl(lessons[1] ?? '', '/view'), token.l);
    await position(token.l, lessons[1] ?? '', 40);

    const recent = (await api(app, 'GET', `${org()}/me/recent`, token.l)).json() as {
      lessonId: string;
    }[];
    expect(recent.map((r) => r.lessonId)).toEqual([lessons[1], lessons[0]]);

    // Lesson two was opened last and isn't finished: resume it, at the saved position
    const resume = (await api(app, 'GET', `${org()}/me/continue`, token.l)).json() as {
      next: Next;
      totalLessons: number;
    }[];
    expect(resume[0]?.totalLessons).toBe(3);
    expect(resume[0]?.next).toMatchObject({ lessonId: lessons[1], positionSeconds: 40 });

    // Finish lesson two: the first unfinished lesson (one) is next, at its own saved position
    await api(app, 'PUT', lessonUrl(lessons[1] ?? '', '/progress'), token.l, { completed: true });
    const after = (await api(app, 'GET', `${org()}/me/continue`, token.l)).json() as {
      next: Next;
    }[];
    expect(after[0]?.next).toMatchObject({ lessonId: lessons[0], positionSeconds: 96 });
  });

  it('builds a history from what the learner did, newest first', async () => {
    const all = (await api(app, 'GET', `${org()}/me/history`, token.l)).json();
    const types = (all.items as { type: string }[]).map((i) => i.type);
    expect(types).toContain('enrolled');
    expect(types).toContain('lesson_completed');
    expect(all.items[0].type).toBe('lesson_completed');
    expect(all.items[0].lessonTitle).toBe('Lesson two');

    const page1 = (await api(app, 'GET', `${org()}/me/history?limit=1`, token.l)).json();
    expect(page1.items).toHaveLength(1);
    expect(page1.nextBefore).not.toBeNull();
    const page2 = (
      await api(app, 'GET', `${org()}/me/history?limit=1&before=${page1.nextBefore}`, token.l)
    ).json();
    expect(page2.items[0].type).toBe('enrolled');
    expect(page2.nextBefore).toBeNull();
  });

  it('reports streaks and time spent', async () => {
    const stats = (await api(app, 'GET', `${org()}/me/stats`, token.l)).json();
    expect(stats.streak).toMatchObject({ current: 1, longest: 1, activeToday: true });
    expect(stats.thisWeek.lessons).toBeGreaterThanOrEqual(1);
    expect(stats.totals.lessonsCompleted).toBe(1);
    expect(stats.totals.coursesCompleted).toBe(0);

    // A learner with no activity has no streak
    const quiet = (await api(app, 'GET', `${org()}/me/stats`, token.m)).json();
    expect(quiet.streak).toEqual({ current: 0, longest: 0, activeToday: false });
  });

  it('saves and lists bookmarks, idempotently', async () => {
    const save = () => api(app, 'PUT', `${base}/bookmark`, token.l);
    expect((await save()).statusCode).toBe(204);
    expect((await save()).statusCode).toBe(204);
    expect(
      (await api(app, 'PUT', lessonUrl(lessons[2] ?? '', '/bookmark'), token.l)).statusCode,
    ).toBe(204);
    expect((await api(app, 'PUT', lessonUrl(randomUUID(), '/bookmark'), token.l)).statusCode).toBe(
      404,
    );

    const list = (await api(app, 'GET', `${org()}/me/bookmarks`, token.l)).json();
    expect(list.courses.map((c: { courseId: string }) => c.courseId)).toEqual([courseId]);
    expect(list.lessons.map((l: { title: string }) => l.title)).toEqual(['Lesson three']);

    expect((await api(app, 'DELETE', `${base}/bookmark`, token.l)).statusCode).toBe(204);
    expect(
      (await api(app, 'DELETE', lessonUrl(lessons[2] ?? '', '/bookmark'), token.l)).statusCode,
    ).toBe(204);
    const empty = (await api(app, 'GET', `${org()}/me/bookmarks`, token.l)).json();
    expect(empty).toEqual({ courses: [], lessons: [] });

    // Bookmarks don't need an enrollment, only a visible course
    expect((await api(app, 'PUT', `${base}/bookmark`, token.m)).statusCode).toBe(204);
  });

  it('keeps notes private and tied to lessons the learner can access', async () => {
    const notes = lessonUrl(lessons[0] ?? '', '/notes');

    const blocked = await api(app, 'POST', notes, token.m, { body: 'sneaky' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('NOT_ENROLLED');

    const created = await api(app, 'POST', notes, token.l, {
      body: 'Remember this',
      videoSeconds: 42,
    });
    expect(created.statusCode).toBe(201);
    const noteId = created.json().id as string;
    expect((await api(app, 'POST', notes, token.l, { body: '   ' })).statusCode).toBe(400);

    const listed = (await api(app, 'GET', notes, token.l)).json();
    expect(listed).toHaveLength(1);
    expect(listed[0].videoSeconds).toBe(42);

    const edited = await api(app, 'PATCH', `${base}/notes/${noteId}`, token.l, {
      body: 'Remember this well',
    });
    expect(edited.json().body).toBe('Remember this well');
    // Someone else can neither edit nor delete it
    expect(
      (await api(app, 'PATCH', `${base}/notes/${noteId}`, token.a, { body: 'x' })).statusCode,
    ).toBe(404);
    expect((await api(app, 'DELETE', `${base}/notes/${noteId}`, token.a)).statusCode).toBe(404);

    const mine = (await api(app, 'GET', `${org()}/me/notes?courseId=${courseId}`, token.l)).json();
    expect(mine.items[0]).toMatchObject({
      lessonTitle: 'Lesson one',
      courseTitle: 'Learner Tools Course',
    });

    // A preview lesson can be annotated without enrolling
    await api(app, 'PATCH', lessonUrl(lessons[2] ?? ''), token.a, { isPreview: true });
    expect(
      (
        await api(app, 'POST', lessonUrl(lessons[2] ?? '', '/notes'), token.m, {
          body: 'preview note',
        })
      ).statusCode,
    ).toBe(201);

    expect((await api(app, 'DELETE', `${base}/notes/${noteId}`, token.l)).statusCode).toBe(204);
    expect((await api(app, 'GET', notes, token.l)).json()).toEqual([]);
  });

  it('lists the downloadable resources of a course for enrolled learners', async () => {
    await withTenant(app.prisma, orgId, (db) =>
      db.attachment.create({
        data: {
          id: randomUUID(),
          orgId,
          courseId,
          lessonId: lessons[1] ?? '',
          storageKey: `orgs/${orgId}/attachments/${randomUUID()}`,
          fileName: 'slides.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1234,
        },
      }),
    );

    const resources = (await api(app, 'GET', `${base}/resources`, token.l)).json();
    expect(resources).toHaveLength(1);
    expect(resources[0]).toMatchObject({
      fileName: 'slides.pdf',
      lessonTitle: 'Lesson two',
      sizeBytes: 1234,
    });

    expect((await api(app, 'GET', `${base}/resources`, token.m)).statusCode).toBe(403);
    expect((await api(app, 'GET', `${base}/resources`, token.a)).statusCode).toBe(200);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/me/stats`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${base}/resources`, token.o)).statusCode).toBe(404);
  });
});
