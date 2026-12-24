import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { StorageService } from '../infra/storage/storage.js';
import { sweepOrphanFiles } from '../jobs/handlers/sweep-orphan-files.js';
import {
  api,
  fakeMailer,
  fakeStorage,
  jobContext,
  multipartBody,
  registerUser,
  type App,
} from './helpers.js';

type Named = { id: string; name?: string; title?: string };
type TreeNode = {
  id: string;
  courseCount: number;
  children: { id: string; courseCount: number }[];
};

describe('catalog metadata', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    i: `i-${run}@example.com`, // instructor
    l: `l-${run}@example.com`, // learner
    m: `m-${run}@example.com`, // another learner
    o: `o-${run}@example.com`, // outsider
  };
  const token = { a: '', i: '', l: '', m: '', o: '' };
  const id = { a: '', i: '', l: '', m: '', o: '' };
  let orgId = '';
  let course1 = '';
  let course2 = '';
  let programming = '';
  let web = '';
  const org = () => `/orgs/${orgId}`;

  const createCourse = async (title: string, publish: boolean) => {
    const slug = `${title.toLowerCase().replace(/\W+/g, '-')}-${run}`;
    const res = await api(app, 'POST', `${org()}/courses`, token.a, { title, slug });
    const courseId = res.json().id as string;
    if (publish) {
      await api(app, 'PATCH', `${org()}/courses/${courseId}/status`, token.a, {
        status: 'PUBLISHED',
      });
    }
    return courseId;
  };
  const courseUrl = (courseId: string, path = '') => `${org()}/courses/${courseId}${path}`;

  beforeAll(async () => {
    app = await buildApp();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      const user = await registerUser(app, emails[key], key);
      token[key] = user.accessToken;
      id[key] = user.id;
    }
    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    const roles = { i: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER' } as const;
    for (const key of ['i', 'l', 'm'] as const) {
      await api(app, 'POST', `${org()}/members`, token.a, { email: emails[key], role: roles[key] });
    }
    course1 = await createCourse('Intro Course', true);
    course2 = await createCourse('Advanced Course', true);
  });

  afterAll(async () => {
    await app.prisma.domainEvent.deleteMany({
      where: { OR: [{ orgId }, { actorId: { in: Object.values(id) } }] },
    });
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('builds a two-level category tree', async () => {
    const top = await api(app, 'POST', `${org()}/categories`, token.a, {
      name: 'Programming',
      slug: `programming-${run}`,
    });
    expect(top.statusCode).toBe(201);
    programming = top.json().id;

    const child = await api(app, 'POST', `${org()}/categories`, token.a, {
      name: 'Web',
      slug: `web-${run}`,
      parentId: programming,
    });
    expect(child.statusCode).toBe(201);
    web = child.json().id;

    const tooDeep = await api(app, 'POST', `${org()}/categories`, token.a, {
      name: 'Frontend',
      slug: `frontend-${run}`,
      parentId: web,
    });
    expect(tooDeep.statusCode).toBe(400);

    const duplicate = await api(app, 'POST', `${org()}/categories`, token.a, {
      name: 'Again',
      slug: `web-${run}`,
    });
    expect(duplicate.statusCode).toBe(409);

    const forbidden = await api(app, 'POST', `${org()}/categories`, token.l, {
      name: 'Nope',
      slug: `nope-${run}`,
    });
    expect(forbidden.statusCode).toBe(403);

    // A category that has subcategories can't itself become a subcategory
    const other = await api(app, 'POST', `${org()}/categories`, token.a, {
      name: 'Design',
      slug: `design-${run}`,
    });
    const moved = await api(app, 'PATCH', `${org()}/categories/${programming}`, token.a, {
      parentId: other.json().id,
    });
    expect(moved.statusCode).toBe(400);

    const tree = (await api(app, 'GET', `${org()}/categories`, token.l)).json() as TreeNode[];
    const node = tree.find((c) => c.id === programming);
    expect(node?.children.map((c) => c.id)).toEqual([web]);
  });

  it('assigns categories to a course and protects categories in use', async () => {
    const assign = await api(app, 'PUT', courseUrl(course1, '/categories'), token.i, {
      categoryIds: [web],
    });
    expect(assign.statusCode).toBe(200);
    expect((assign.json().categories as Named[]).map((c) => c.id)).toEqual([web]);

    const unknown = await api(app, 'PUT', courseUrl(course1, '/categories'), token.i, {
      categoryIds: [randomUUID()],
    });
    expect(unknown.statusCode).toBe(404);
    expect(
      (await api(app, 'PUT', courseUrl(course1, '/categories'), token.l, { categoryIds: [] }))
        .statusCode,
    ).toBe(403);

    const tree = (await api(app, 'GET', `${org()}/categories`, token.l)).json() as TreeNode[];
    expect(tree.find((c) => c.id === programming)?.children[0]?.courseCount).toBe(1);

    expect((await api(app, 'DELETE', `${org()}/categories/${web}`, token.a)).statusCode).toBe(409);
    expect(
      (await api(app, 'DELETE', `${org()}/categories/${programming}`, token.a)).statusCode,
    ).toBe(409);
  });

  it('stores normalized metadata and rejects bad input', async () => {
    const res = await api(app, 'PATCH', courseUrl(course1, '/metadata'), token.i, {
      description: '# About\nLong description',
      level: 'BEGINNER',
      language: 'pt-BR',
      objectives: ['Build an API', 'Write tests'],
      tags: ['TypeScript', 'typescript', 'node-js'],
      keywords: ['Backend', 'API'],
      promoVideoUrl: 'https://www.youtube.com/watch?v=abc123',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      level: 'BEGINNER',
      language: 'pt-BR',
      objectives: ['Build an API', 'Write tests'],
      tags: ['typescript', 'node-js'], // lowercased and de-duplicated
      keywords: ['backend', 'api'],
    });

    const patch = (body: object) =>
      api(app, 'PATCH', courseUrl(course1, '/metadata'), token.i, body);
    expect((await patch({ promoVideoUrl: 'https://evil.example.com/v' })).statusCode).toBe(400);
    expect((await patch({ promoVideoUrl: 'http://youtube.com/watch?v=x' })).statusCode).toBe(400);
    expect((await patch({ tags: ['Not A Tag!'] })).statusCode).toBe(400);
    expect((await patch({ tags: Array.from({ length: 16 }, (_, n) => `t${n}`) })).statusCode).toBe(
      400,
    );
    expect((await patch({ language: 'english' })).statusCode).toBe(400);
    expect((await patch({})).statusCode).toBe(400);

    const suggestions = await api(app, 'GET', `${org()}/tags`, token.l);
    expect(suggestions.json()).toContainEqual({ tag: 'typescript', count: 1 });
  });

  it('stores a 16:9 thumbnail, replaces it, and sweeps stale ones', async () => {
    const upload = async (bearer: string, content: Buffer, filename: string, type: string) => {
      const body = await multipartBody(content, filename, type);
      return app.inject({
        method: 'PUT',
        url: `/api/v1${courseUrl(course1, '/thumbnail')}`,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': body.contentType },
        payload: body.payload,
      });
    };
    const png = await sharp({
      create: { width: 900, height: 900, channels: 3, background: '#ff8800' },
    })
      .png()
      .toBuffer();

    expect((await upload(token.l, png, 't.png', 'image/png')).statusCode).toBe(403);
    expect((await upload(token.i, Buffer.from('nope'), 't.png', 'image/png')).statusCode).toBe(400);

    const ok = await upload(token.i, png, 't.png', 'image/png');
    expect(ok.statusCode).toBe(200);
    const firstUrl = ok.json().thumbnailUrl as string;
    const file = await fetch(firstUrl);
    const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([1280, 720]);

    expect((await upload(token.i, png, 't2.png', 'image/png')).statusCode).toBe(200);
    expect((await fetch(firstUrl)).status).toBe(404); // the replaced file is gone

    // The sweeper keeps the current thumbnail and removes a stale one
    const course = await app.prisma.course.findUniqueOrThrow({ where: { id: course1 } });
    const currentKey = course.thumbnailKey ?? '';
    const staleKey = `orgs/${orgId}/courses/${course1}/thumbnail-${randomUUID()}.webp`;
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const deleted: string[] = [];
    const storage: StorageService = {
      ...fakeStorage(),
      list: async () => ({
        objects: [
          { key: currentKey, lastModified: old },
          { key: staleKey, lastModified: old },
        ],
        nextToken: undefined,
      }),
      delete: async (key) => {
        deleted.push(key);
      },
    };
    await sweepOrphanFiles(
      { ...jobContext(app, fakeMailer().mailer), storage },
      { dryRun: false, minAgeMs: 24 * 60 * 60 * 1000 },
    );
    expect(deleted).toEqual([staleKey]);

    expect((await api(app, 'DELETE', courseUrl(course1, '/thumbnail'), token.i)).statusCode).toBe(
      204,
    );
    expect(
      (await api(app, 'GET', courseUrl(course1, '/details'), token.l)).json().thumbnailUrl,
    ).toBeNull();
  });

  it('enforces prerequisites for self-enrollment, but not for staff', async () => {
    const set = (courseId: string, courseIds: string[]) =>
      api(app, 'PUT', courseUrl(courseId, '/prerequisites'), token.a, { courseIds });

    expect((await set(course2, [course2])).statusCode).toBe(400);
    expect((await set(course2, [randomUUID()])).statusCode).toBe(404);
    expect((await set(course2, [course1])).statusCode).toBe(200);
    // course1 can't require course2 now: that would be a circle
    expect((await set(course1, [course2])).statusCode).toBe(409);

    const blocked = await api(app, 'POST', courseUrl(course2, '/enroll'), token.l);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('PREREQUISITES_NOT_MET');
    expect(blocked.json().error.message).toContain('Intro Course');

    // Staff can enroll anyone regardless
    const byStaff = await api(app, 'POST', courseUrl(course2, '/enrollments'), token.a, {
      userId: id.m,
    });
    expect(byStaff.statusCode).toBe(201);

    // The learner completes the prerequisite, and is then allowed in
    const section = await api(app, 'POST', courseUrl(course1, '/sections'), token.a, {
      title: 'S1',
    });
    const lesson = await api(
      app,
      'POST',
      courseUrl(course1, `/sections/${section.json().id}/lessons`),
      token.a,
      { type: 'TEXT', title: 'L1', content: 'Hello' },
    );
    expect((await api(app, 'POST', courseUrl(course1, '/enroll'), token.l)).statusCode).toBe(201);
    const done = await api(
      app,
      'PUT',
      courseUrl(course1, `/lessons/${lesson.json().id}/progress`),
      token.l,
      {
        completed: true,
      },
    );
    expect(done.json().status).toBe('COMPLETED');

    expect((await api(app, 'POST', courseUrl(course2, '/enroll'), token.l)).statusCode).toBe(201);
  });

  it('assigns instructors, and creators start as the first one', async () => {
    const fresh = await createCourse('Fresh Course', false);
    const details = await api(app, 'GET', courseUrl(fresh, '/details'), token.a);
    expect((details.json().instructors as { userId: string }[]).map((i) => i.userId)).toEqual([
      id.a,
    ]);

    // Headlines come from the account profile
    await api(app, 'PATCH', '/users/me', token.i, {
      headline: 'Senior engineer',
      bio: 'Teaches APIs.',
    });

    const set = (userIds: string[]) =>
      api(app, 'PUT', courseUrl(course1, '/instructors'), token.a, { userIds });
    const ok = await set([id.i, id.a]);
    expect(ok.statusCode).toBe(200);
    expect((ok.json().instructors as { userId: string }[]).map((i) => i.userId)).toEqual([
      id.i,
      id.a,
    ]);
    expect(ok.json().instructors[0].headline).toBe('Senior engineer');

    // Learners and non-members can't teach
    expect((await set([id.l])).statusCode).toBe(400);
    expect((await set([id.o])).statusCode).toBe(400);
    expect((await set([])).statusCode).toBe(400);

    const directory = await api(app, 'GET', `${org()}/instructors`, token.l);
    const entry = (directory.json() as { userId: string; courseCount: number }[]).find(
      (i) => i.userId === id.i,
    );
    expect(entry?.courseCount).toBe(1);

    const profile = await api(app, 'GET', `${org()}/instructors/${id.i}`, token.l);
    expect(profile.statusCode).toBe(200);
    expect((profile.json().courses as { id: string }[]).map((c) => c.id)).toEqual([course1]);
    expect((await api(app, 'GET', `${org()}/instructors/${id.l}`, token.l)).statusCode).toBe(404);
  });

  it('hides draft courses from learners and keeps tenants apart', async () => {
    const draft = await createCourse('Secret Draft', false);
    expect((await api(app, 'GET', courseUrl(draft, '/details'), token.l)).statusCode).toBe(404);
    expect((await api(app, 'GET', courseUrl(draft, '/details'), token.a)).statusCode).toBe(200);

    expect((await api(app, 'GET', courseUrl(course1, '/details'), token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/categories`, token.o)).statusCode).toBe(404);
  });

  it('lets unused categories be removed', async () => {
    await api(app, 'PUT', courseUrl(course1, '/categories'), token.a, { categoryIds: [] });
    expect((await api(app, 'DELETE', `${org()}/categories/${web}`, token.a)).statusCode).toBe(204);
    expect(
      (await api(app, 'DELETE', `${org()}/categories/${programming}`, token.a)).statusCode,
    ).toBe(204);
  });
});
