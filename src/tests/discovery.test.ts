import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { reconcileRatings } from '../jobs/handlers/reconcile-ratings.js';
import { withTenant } from '../shared/db/tenant.js';
import { api, registerUser, type App } from './helpers.js';

type Card = { id: string; title: string; myEnrollment?: string | null };
type Page = { items: Card[]; page: number; pageSize: number; total: number };
type Course = { id: string; slug: string };

const quietLog = { info() {}, warn() {}, error() {} };

describe('discovery', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    i: `i-${run}@example.com`, // instructor
    l: `l-${run}@example.com`, // learner
    m: `m-${run}@example.com`, // learner
    o: `o-${run}@example.com`, // outsider
  };
  const token = { a: '', i: '', l: '', m: '', o: '' };
  const id = { a: '', i: '', l: '', m: '', o: '' };
  const orgSlug = `org-${run}`;
  let orgId = '';
  let ts: Course;
  let node: Course;
  let cooking: Course;
  let draft: Course;
  let webSlug = '';
  let foodSlug = '';
  let lesson1 = '';
  let lesson2 = '';
  const org = () => `/orgs/${orgId}`;
  const url = (c: Course, path = '') => `${org()}/courses/${c.id}${path}`;
  const publicGet = (path: string) =>
    app.inject({ method: 'GET', url: `/api/v1/public/orgs/${orgSlug}${path}` });
  const search = async (qs: string, bearer = token.l) =>
    (await api(app, 'GET', `${org()}/catalog/courses?${qs}`, bearer)).json() as Page;
  const ids = (page: Page) => page.items.map((c) => c.id);

  const createCourse = async (
    title: string,
    meta: { summary?: string; tags: string[]; level: string; language?: string },
    publish = true,
  ): Promise<Course> => {
    const slug = `${title.toLowerCase().replace(/\W+/g, '-')}-${run}`;
    const created = await api(app, 'POST', `${org()}/courses`, token.a, {
      title,
      slug,
      summary: meta.summary,
    });
    const course = { id: created.json().id as string, slug };
    await api(app, 'PATCH', url(course, '/metadata'), token.a, {
      tags: meta.tags,
      level: meta.level,
      language: meta.language ?? 'en',
    });
    if (publish) {
      await api(app, 'PATCH', url(course, '/status'), token.a, { status: 'PUBLISHED' });
    }
    return course;
  };

  beforeAll(async () => {
    app = await buildApp();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      const user = await registerUser(app, emails[key], key);
      token[key] = user.accessToken;
      id[key] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: orgSlug })).json().id;
    const roles = { i: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER' } as const;
    for (const key of ['i', 'l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[key], role: roles[key] });
    }

    ts = await createCourse('TypeScript Fundamentals', {
      summary: 'Learn typescript basics',
      tags: ['typescript', 'node'],
      level: 'BEGINNER',
    });
    node = await createCourse('Advanced Node Patterns', { tags: ['node'], level: 'ADVANCED' });
    cooking = await createCourse('Cooking Basics', {
      tags: ['cooking'],
      level: 'BEGINNER',
      language: 'fr',
    });
    draft = await createCourse('Secret Draft', { tags: ['secret'], level: 'BEGINNER' }, false);

    // Categories: "web" has two courses, "food" one
    webSlug = `web-${run}`;
    foodSlug = `food-${run}`;
    const web = (
      await api(app, 'POST', `${org()}/categories`, token.a, { name: 'Web', slug: webSlug })
    ).json().id;
    const food = (
      await api(app, 'POST', `${org()}/categories`, token.a, { name: 'Food', slug: foodSlug })
    ).json().id;
    await api(app, 'PUT', url(ts, '/categories'), token.a, { categoryIds: [web] });
    await api(app, 'PUT', url(node, '/categories'), token.a, { categoryIds: [web] });
    await api(app, 'PUT', url(cooking, '/categories'), token.a, { categoryIds: [food] });

    await api(app, 'PUT', url(ts, '/instructors'), token.a, { userIds: [id.i, id.a] });

    const section = await api(app, 'POST', url(ts, '/sections'), token.a, { title: 'S1' });
    const sectionId = section.json().id as string;
    for (const title of ['Welcome', 'Deep dive']) {
      const lesson = await api(app, 'POST', url(ts, `/sections/${sectionId}/lessons`), token.a, {
        type: 'TEXT',
        title,
        content: `${title} content`,
      });
      if (title === 'Welcome') lesson1 = lesson.json().id;
      else lesson2 = lesson.json().id;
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

  it('searches with ranking, filters, sorting and pagination', async () => {
    expect(ids(await search('q=typescript'))).toEqual([ts.id]);
    // "node" is in the title of one course and only in the tags of the other
    expect(ids(await search('q=node'))).toEqual([node.id, ts.id]);

    expect(ids(await search('level=ADVANCED'))).toEqual([node.id]);
    expect(ids(await search('language=fr'))).toEqual([cooking.id]);
    expect(ids(await search('tag=cooking'))).toEqual([cooking.id]);
    expect(ids(await search(`category=${foodSlug}`))).toEqual([cooking.id]);
    expect(ids(await search(`category=${webSlug}`)).sort()).toEqual([ts.id, node.id].sort());
    expect(ids(await search(`instructor=${id.i}`))).toEqual([ts.id]);
    expect((await search('category=no-such-category')).total).toBe(0);

    // Drafts never appear
    const everything = await search('');
    expect(everything.total).toBe(3);
    expect(ids(everything)).not.toContain(draft.id);

    const first = await search('sort=title&pageSize=2');
    expect(first.items.map((c) => c.title)).toEqual(['Advanced Node Patterns', 'Cooking Basics']);
    const second = await search('sort=title&pageSize=2&page=2');
    expect(second.items.map((c) => c.title)).toEqual(['TypeScript Fundamentals']);
    expect(second.total).toBe(3);

    // Bad input is rejected; hostile-looking search text is just text
    expect(
      (await api(app, 'GET', `${org()}/catalog/courses?pageSize=500`, token.l)).statusCode,
    ).toBe(400);
    const hostile = await api(
      app,
      'GET',
      `${org()}/catalog/courses?q=${encodeURIComponent("'; DROP TABLE courses; --")}`,
      token.l,
    );
    expect(hostile.statusCode).toBe(200);
  });

  it('lets staff feature courses, and shows them to members', async () => {
    const forbidden = await api(app, 'PUT', url(node, '/featured'), token.l, { featured: true });
    expect(forbidden.statusCode).toBe(403);
    expect(
      (await api(app, 'PUT', url(draft, '/featured'), token.a, { featured: true })).statusCode,
    ).toBe(409);

    expect(
      (await api(app, 'PUT', url(node, '/featured'), token.a, { featured: true })).statusCode,
    ).toBe(204);
    const featured = (await api(app, 'GET', `${org()}/catalog/featured`, token.l)).json() as Card[];
    expect(featured.map((c) => c.id)).toEqual([node.id]);
  });

  it('opens preview lessons to members who are not enrolled', async () => {
    const locked = await api(app, 'GET', url(ts, `/lessons/${lesson1}`), token.l);
    expect(locked.statusCode).toBe(403);
    expect(locked.json().error.code).toBe('NOT_ENROLLED');

    const byLearner = await api(app, 'PATCH', url(ts, `/lessons/${lesson1}`), token.l, {
      isPreview: true,
    });
    expect(byLearner.statusCode).toBe(403);
    const flagged = await api(app, 'PATCH', url(ts, `/lessons/${lesson1}`), token.i, {
      isPreview: true,
    });
    expect(flagged.statusCode).toBe(200);
    expect(flagged.json().isPreview).toBe(true);

    expect((await api(app, 'GET', url(ts, `/lessons/${lesson1}`), token.l)).statusCode).toBe(200);
    expect((await api(app, 'GET', url(ts, `/lessons/${lesson2}`), token.l)).statusCode).toBe(403);
  });

  it('requires earned eligibility to review, and keeps the summary right', async () => {
    const review = (bearer: string, rating: number, extra: object = {}) =>
      api(app, 'PUT', url(ts, '/reviews/me'), bearer, { rating, ...extra });

    // Not enrolled, then enrolled without progress, then allowed
    expect((await review(token.l, 5)).statusCode).toBe(403);
    expect((await api(app, 'POST', url(ts, '/enroll'), token.l)).statusCode).toBe(201);
    expect((await api(app, 'POST', url(ts, '/enroll'), token.m)).statusCode).toBe(201);
    const noProgress = await review(token.l, 5);
    expect(noProgress.statusCode).toBe(403);
    expect(noProgress.json().error.code).toBe('REVIEW_NOT_ALLOWED');

    for (const bearer of [token.l, token.m]) {
      await api(app, 'PUT', url(ts, `/lessons/${lesson1}/progress`), bearer, { completed: true });
    }
    expect((await review(token.l, 6)).statusCode).toBe(400);
    expect((await review(token.i, 5)).statusCode).toBe(403); // instructors can't review their own course

    expect((await review(token.l, 5, { title: 'Great', body: 'Learned a lot' })).statusCode).toBe(
      200,
    );
    expect((await review(token.m, 3)).statusCode).toBe(200);

    const list = await api(app, 'GET', url(ts, '/reviews'), token.l);
    expect(list.json().summary).toMatchObject({
      average: 4,
      count: 2,
      distribution: [0, 0, 1, 0, 1],
    });
    const mine = (list.json().items as { mine: boolean; rating: number }[]).find((r) => r.mine);
    expect(mine?.rating).toBe(5);

    // Changing a rating adjusts the average; deleting removes it
    await review(token.l, 4);
    expect((await api(app, 'GET', url(ts, '/reviews'), token.l)).json().summary.average).toBe(3.5);
    expect((await api(app, 'DELETE', url(ts, '/reviews/me'), token.l)).statusCode).toBe(204);
    expect((await api(app, 'GET', url(ts, '/reviews'), token.l)).json().summary).toMatchObject({
      average: 3,
      count: 1,
    });

    // Moderation: learners can't, staff can
    const remaining = (await api(app, 'GET', url(ts, '/reviews'), token.a)).json().items[0]
      .id as string;
    expect((await api(app, 'DELETE', url(ts, `/reviews/${remaining}`), token.m)).statusCode).toBe(
      403,
    );
    expect((await api(app, 'DELETE', url(ts, `/reviews/${remaining}`), token.a)).statusCode).toBe(
      204,
    );
    expect((await api(app, 'GET', url(ts, '/reviews'), token.a)).json().summary).toMatchObject({
      average: null,
      count: 0,
    });
  });

  it('can switch reviews off per organization', async () => {
    const setting = (enabled: boolean) =>
      api(app, 'PATCH', `${org()}/settings`, token.a, {
        set: { catalog: { reviewsEnabled: enabled } },
      });
    await setting(false);
    const off = await api(app, 'PUT', url(ts, '/reviews/me'), token.l, { rating: 5 });
    expect(off.statusCode).toBe(403);
    expect(off.json().error.code).toBe('REVIEWS_DISABLED');
    await setting(true);
  });

  it('sorts by popularity and recommends from what a learner has taken', async () => {
    // Two learners are enrolled in TypeScript, nobody in the others
    expect(ids(await search('sort=popular'))[0]).toBe(ts.id);
    const mineFlag = (await search('', token.l)).items.find((c) => c.id === ts.id);
    expect(mineFlag?.myEnrollment).toBe('ACTIVE');

    // L took a "node" + "web" course: the other web/node course ranks above cooking
    const recommended = (
      await api(app, 'GET', `${org()}/catalog/recommended`, token.l)
    ).json() as Card[];
    expect(recommended.map((c) => c.id)).toEqual([node.id, cooking.id]);
    expect(recommended.map((c) => c.id)).not.toContain(draft.id);
  });

  it('keeps the public catalog closed until the organization opts in', async () => {
    expect((await publicGet('')).statusCode).toBe(404);
    expect((await publicGet('/courses')).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/public/orgs/no-such-org/courses' }))
        .statusCode,
    ).toBe(404);

    const open = await api(app, 'PATCH', `${org()}/settings`, token.a, {
      set: { catalog: { publicCatalog: true } },
    });
    expect(open.statusCode).toBe(200);
  });

  it('serves the public catalog without a login, and only public data', async () => {
    const info = await publicGet('');
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ name: 'Org', slug: orgSlug, primaryColor: '#4f46e5' });

    const list = await publicGet('/courses?sort=title');
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toContain('max-age');
    const page = list.json() as Page;
    expect(page.total).toBe(3);
    expect(ids(page)).not.toContain(draft.id);
    expect(page.items[0]).not.toHaveProperty('myEnrollment');
    // A repeat request (served from the cache) returns the same thing
    expect((await publicGet('/courses?sort=title')).json()).toEqual(page);

    const found = await publicGet('/courses?q=typescript');
    expect(ids(found.json() as Page)).toEqual([ts.id]);

    const detail = await publicGet(`/courses/${ts.slug}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().learnerCount).toBe(2);
    const lessons = detail.json().outline[0].lessons as { id: string; isPreview: boolean }[];
    expect(lessons.map((l) => l.isPreview)).toEqual([true, false]);
    expect((await publicGet(`/courses/${draft.slug}`)).statusCode).toBe(404);

    // Previews are readable by anyone; other lessons look like they don't exist
    const preview = await publicGet(`/courses/${ts.slug}/lessons/${lesson1}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().content).toBe('Welcome content');
    expect((await publicGet(`/courses/${ts.slug}/lessons/${lesson2}`)).statusCode).toBe(404);

    expect((await publicGet(`/courses/${ts.slug}/reviews`)).statusCode).toBe(200);
    expect((await publicGet('/categories')).statusCode).toBe(200);

    // Closing the catalog hides everything again (the cached data is never served without this check)
    await api(app, 'PATCH', `${org()}/settings`, token.a, { reset: ['catalog.publicCatalog'] });
    expect((await publicGet('/courses')).statusCode).toBe(404);
  });

  it('repairs drifting rating counters', async () => {
    await api(app, 'PATCH', `${org()}/settings`, token.a, {
      set: { catalog: { reviewsEnabled: true } },
    });
    expect((await api(app, 'PUT', url(ts, '/reviews/me'), token.l, { rating: 4 })).statusCode).toBe(
      200,
    );

    await withTenant(app.prisma, orgId, (db) =>
      db.course.update({ where: { id: ts.id }, data: { ratingCount: 99, ratingSum: 1 } }),
    );
    await reconcileRatings({ prisma: app.prisma, log: quietLog });

    const course = await withTenant(app.prisma, orgId, (db) =>
      db.course.findUniqueOrThrow({ where: { id: ts.id } }),
    );
    expect([course.ratingCount, course.ratingSum]).toEqual([1, 4]);
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/catalog/courses`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', url(ts, '/reviews'), token.o)).statusCode).toBe(404);
  });
});
