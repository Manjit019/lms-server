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

describe('organization settings', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const emails = {
    a: `a-${run}@example.com`, // owner
    l: `l-${run}@example.com`, // learner
    m: `m-${run}@example.com`, // second learner
    o: `o-${run}@example.com`, // outsider
  };
  const token = { a: '', l: '', m: '', o: '' };
  const id = { l: '' };
  let orgId = '';
  let courseId = '';
  const settingsUrl = () => `/orgs/${orgId}/settings`;

  beforeAll(async () => {
    app = await buildApp();
    token.a = (await registerUser(app, emails.a)).accessToken;
    const l = await registerUser(app, emails.l);
    token.l = l.accessToken;
    id.l = l.id;
    token.m = (await registerUser(app, emails.m)).accessToken;
    token.o = (await registerUser(app, emails.o)).accessToken;

    orgId = (await api(app, 'POST', '/orgs', token.a, { name: 'Org', slug: `org-${run}` })).json()
      .id;
    for (const email of [emails.l, emails.m]) {
      await api(app, 'POST', `/orgs/${orgId}/members`, token.a, { email, role: 'LEARNER' });
    }

    courseId = (
      await api(app, 'POST', `/orgs/${orgId}/courses`, token.a, {
        title: 'Settings Course',
        slug: `settings-${run}`,
      })
    ).json().id;
    await api(app, 'PATCH', `/orgs/${orgId}/courses/${courseId}/status`, token.a, {
      status: 'PUBLISHED',
    });
  });

  afterAll(async () => {
    await app.prisma.organization.deleteMany({ where: { id: orgId } });
    await app.prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await app.close();
  });

  it('shows defaults to every member', async () => {
    const res = await api(app, 'GET', settingsUrl(), token.l);
    expect(res.statusCode).toBe(200);
    expect(res.json().settings).toMatchObject({
      branding: { primaryColor: '#4f46e5' },
      locale: { timezone: 'UTC', language: 'en' },
      contact: { supportEmail: null, website: null },
      enrollment: { selfEnrollment: true, requireVerifiedEmail: false },
    });
    expect(res.json().logoUrl).toBeNull();
  });

  it('lets only privileged roles change settings, and merges partial updates', async () => {
    const denied = await api(app, 'PATCH', settingsUrl(), token.l, { name: 'Hijacked' });
    expect(denied.statusCode).toBe(403);

    const first = await api(app, 'PATCH', settingsUrl(), token.a, {
      name: 'New Name',
      description: 'About us',
      set: { branding: { primaryColor: '#ff0000' }, contact: { website: 'https://example.com' } },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ name: 'New Name', description: 'About us' });

    // A second, separate update must not lose the first one's values
    const second = await api(app, 'PATCH', settingsUrl(), token.a, {
      set: { locale: { timezone: 'Europe/Paris' } },
    });
    expect(second.json().settings).toMatchObject({
      branding: { primaryColor: '#ff0000' },
      locale: { timezone: 'Europe/Paris', language: 'en' },
      contact: { website: 'https://example.com' },
    });

    // Learners see the new values
    const seen = await api(app, 'GET', settingsUrl(), token.l);
    expect(seen.json().settings.branding.primaryColor).toBe('#ff0000');
  });

  it('rejects typos, bad values and empty updates', async () => {
    const update = (body: object) => api(app, 'PATCH', settingsUrl(), token.a, body);
    expect((await update({ set: { branding: { primaryColour: '#ff0000' } } })).statusCode).toBe(
      400,
    );
    expect((await update({ set: { branding: { primaryColor: 'red' } } })).statusCode).toBe(400);
    expect(
      (await update({ set: { contact: { website: 'http://insecure.test' } } })).statusCode,
    ).toBe(400);
    expect((await update({ set: { locale: { timezone: 'Mars/Olympus' } } })).statusCode).toBe(400);
    expect((await update({ reset: ['branding.nope'] })).statusCode).toBe(400);
    expect((await update({})).statusCode).toBe(400);
  });

  it('resets settings to their defaults', async () => {
    const res = await api(app, 'PATCH', settingsUrl(), token.a, {
      reset: ['branding.primaryColor'],
      set: { contact: { website: null } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().settings.branding.primaryColor).toBe('#4f46e5');
    expect(res.json().settings.contact.website).toBeNull();
  });

  it('enforces the enrollment policies', async () => {
    const enroll = (bearer: string) =>
      api(app, 'POST', `/orgs/${orgId}/courses/${courseId}/enroll`, bearer);

    await api(app, 'PATCH', settingsUrl(), token.a, {
      set: { enrollment: { selfEnrollment: false } },
    });
    const blocked = await enroll(token.l);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('SELF_ENROLLMENT_DISABLED');

    // Staff can still enroll members
    const byStaff = await api(
      app,
      'POST',
      `/orgs/${orgId}/courses/${courseId}/enrollments`,
      token.a,
      {
        userId: id.l,
      },
    );
    expect(byStaff.statusCode).toBe(201);

    // Self-enrollment back on, but now a verified email is required
    await api(app, 'PATCH', settingsUrl(), token.a, {
      set: { enrollment: { selfEnrollment: true, requireVerifiedEmail: true } },
    });
    const unverified = await enroll(token.m);
    expect(unverified.statusCode).toBe(403);
    expect(unverified.json().error.code).toBe('EMAIL_NOT_VERIFIED');

    await app.prisma.user.update({
      where: { email: emails.m },
      data: { emailVerifiedAt: new Date() },
    });
    expect((await enroll(token.m)).statusCode).toBe(201);
  });

  it('stores a resized logo, replaces it, and rejects non-images', async () => {
    const upload = async (bearer: string, content: Buffer, filename: string, type: string) => {
      const body = await multipartBody(content, filename, type);
      return app.inject({
        method: 'PUT',
        url: `/api/v1${settingsUrl()}/logo`,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': body.contentType },
        payload: body.payload,
      });
    };
    const png = await sharp({
      create: { width: 1000, height: 500, channels: 4, background: '#33cc66' },
    })
      .png()
      .toBuffer();

    expect((await upload(token.l, png, 'logo.png', 'image/png')).statusCode).toBe(403);
    expect(
      (await upload(token.a, Buffer.from('not an image'), 'x.png', 'image/png')).statusCode,
    ).toBe(400);

    const ok = await upload(token.a, png, 'logo.png', 'image/png');
    expect(ok.statusCode).toBe(200);
    const file = await fetch(ok.json().logoUrl as string);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/webp');
    const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([512, 256]); // fit inside 512x512, aspect kept

    // Uploading again replaces the logo (the old file is deleted)
    const firstUrl = ok.json().logoUrl as string;
    expect((await upload(token.a, png, 'logo2.png', 'image/png')).statusCode).toBe(200);
    expect((await fetch(firstUrl)).status).toBe(404);
  });

  it('sweeps stale logos but keeps the current one', async () => {
    const org = await app.prisma.organization.findUnique({ where: { id: orgId } });
    const currentKey = org?.logoKey ?? '';
    expect(currentKey).toContain(`orgs/${orgId}/branding/`);

    const staleKey = `orgs/${orgId}/branding/logo-${randomUUID()}.webp`;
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

    expect((await api(app, 'DELETE', `${settingsUrl()}/logo`, token.a)).statusCode).toBe(204);
    expect((await api(app, 'GET', settingsUrl(), token.a)).json().logoUrl).toBeNull();
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', settingsUrl(), token.o)).statusCode).toBe(404);
    expect((await api(app, 'PATCH', settingsUrl(), token.o, { name: 'Nope' })).statusCode).toBe(
      404,
    );
  });
});
