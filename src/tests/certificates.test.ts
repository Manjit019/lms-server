import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { StorageService } from '../infra/storage/storage.js';
import { dispatchPendingEvents } from '../jobs/handlers/dispatch-events.js';
import { sweepOrphanFiles } from '../jobs/handlers/sweep-orphan-files.js';
import { withTenant } from '../shared/db/tenant.js';
import {
  api,
  fakeMailer,
  fakeStorage,
  jobContext,
  multipartBody,
  registerUser,
  waitFor,
  type App,
} from './helpers.js';

type Cert = {
  id: string;
  verificationId: string;
  status: string;
  issuedBy: string;
  expiresAt: string | null;
  learnerName: string;
};

const quietLog = { info() {}, warn() {}, error() {} };
const NAMES = ['a', 'i', 'j', 'l', 'm', 'o'] as const;
type Name = (typeof NAMES)[number];
const ID_PATTERN = /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

describe('certificates', () => {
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
  let templateId = '';
  let lessons: string[] = [];
  let learnerCert: Cert;
  let manualCert: Cert;

  const org = () => `/orgs/${orgId}`;
  const course = () => `${org()}/courses/${courseId}`;
  const publicVerify = (verificationId: string) =>
    app.inject({
      method: 'GET',
      url: `/api/v1/public/certificates/${encodeURIComponent(verificationId)}`,
    });
  const certificatesOf = (bearer: string) => api(app, 'GET', `${course()}/certificates`, bearer);
  const settle = <T>(check: () => Promise<T | false | undefined | null>) =>
    waitFor(async () => {
      await dispatchPendingEvents({ prisma: app.prisma, redis: app.redis, log: quietLog });
      return check();
    });
  const activeCerts = (userId: string) =>
    withTenant(app.prisma, orgId, (db) =>
      db.certificate.findMany({ where: { courseId, userId, status: 'ISSUED' } }),
    );

  beforeAll(async () => {
    app = await buildApp();
    for (const name of NAMES) {
      const user = await registerUser(app, emails[name], name);
      token[name] = user.accessToken;
      id[name] = user.id;
    }
    orgId = (
      await api(app, 'POST', '/orgs', token.a, { name: 'Acme Academy', slug: `org-${run}` })
    ).json().id;
    const roles = { i: 'INSTRUCTOR', j: 'INSTRUCTOR', l: 'LEARNER', m: 'LEARNER' } as const;
    for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
      await api(app, 'POST', `${org()}/members`, token.a, {
        email: emails[name],
        role: roles[name],
      });
    }

    // A logo, so the PDFs are rendered with one
    const png = await sharp({
      create: { width: 300, height: 120, channels: 3, background: '#3366ff' },
    })
      .png()
      .toBuffer();
    const upload = await multipartBody(png, 'logo.png', 'image/png');
    await app.inject({
      method: 'PUT',
      url: `/api/v1${org()}/settings/logo`,
      headers: { authorization: `Bearer ${token.a}`, 'content-type': upload.contentType },
      payload: upload.payload,
    });

    courseId = (
      await api(app, 'POST', `${org()}/courses`, token.a, {
        title: 'Intro to Testing',
        slug: `intro-${run}`,
      })
    ).json().id;
    const section = await api(app, 'POST', `${course()}/sections`, token.a, { title: 'S1' });
    lessons = [];
    for (const title of ['One', 'Two']) {
      const lesson = await api(
        app,
        'POST',
        `${course()}/sections/${section.json().id}/lessons`,
        token.a,
        {
          type: 'TEXT',
          title,
          content: 'Content',
        },
      );
      lessons.push(lesson.json().id as string);
    }
    await api(app, 'PATCH', `${course()}/status`, token.a, { status: 'PUBLISHED' });
    await api(app, 'PUT', `${course()}/instructors`, token.a, { userIds: [id.i, id.a] });
    await api(app, 'POST', `${course()}/enroll`, token.l);
  });

  afterAll(async () => {
    try {
      // Delete tenant-scoped records using tenant context
      await withTenant(app.prisma, orgId, async (db) => {
        await db.courseCertificateConfig.deleteMany({
          where: { orgId },
        });

        await db.certificateTemplate.deleteMany({
          where: { orgId },
        });

        await db.certificate.deleteMany({
          where: { orgId },
        });
      });

      // Continue with organization-level cleanup
      await app.prisma.domainEvent.deleteMany({
        where: {
          OR: [{ orgId }, { actorId: { in: Object.values(id) } }],
        },
      });

      await app.prisma.organization.deleteMany({
        where: { id: orgId },
      });
    } finally {
      await app.close();
    }
  });

  it('manages templates and previews them as PDFs', async () => {
    const body = {
      name: 'Standard',
      signatoryName: 'Dr. Jane Doe',
      signatoryTitle: 'Director',
      accentColor: '#aa3366',
    };
    expect(
      (await api(app, 'POST', `${org()}/certificate-templates`, token.i, body)).statusCode,
    ).toBe(403);

    const created = await api(app, 'POST', `${org()}/certificate-templates`, token.a, body);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ heading: 'Certificate of Completion', courseCount: 0 });
    templateId = created.json().id;

    expect(
      (await api(app, 'POST', `${org()}/certificate-templates`, token.a, body)).statusCode,
    ).toBe(409);
    const badPlaceholder = await api(app, 'POST', `${org()}/certificate-templates`, token.a, {
      name: 'Broken',
      body: 'Awarded to {{nobody}} for something',
    });
    expect(badPlaceholder.statusCode).toBe(400);

    const edited = await api(
      app,
      'PATCH',
      `${org()}/certificate-templates/${templateId}`,
      token.a,
      { heading: 'Certificate of Achievement' },
    );
    expect(edited.json().heading).toBe('Certificate of Achievement');
    expect((await api(app, 'GET', `${org()}/certificate-templates`, token.i)).json()).toHaveLength(
      1,
    );
    expect((await api(app, 'GET', `${org()}/certificate-templates`, token.l)).statusCode).toBe(403);

    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1${org()}/certificate-templates/${templateId}/preview`,
      headers: { authorization: `Bearer ${token.a}` },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toContain('application/pdf');
    expect(preview.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('sets up a course, for its own instructors and administrators only', async () => {
    const set = (bearer: string, body: object) =>
      api(app, 'PUT', `${course()}/certificate`, bearer, body);
    expect((await api(app, 'GET', `${course()}/certificate`, token.i)).json()).toEqual({
      config: null,
    });

    expect((await set(token.j, { templateId })).statusCode).toBe(403); // teaches nothing here
    expect((await set(token.l, { templateId })).statusCode).toBe(403);
    expect((await set(token.i, { templateId: randomUUID() })).statusCode).toBe(404);

    const ok = await set(token.i, { templateId, validForMonths: 12 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().config).toMatchObject({
      templateName: 'Standard',
      autoIssue: true,
      validForMonths: 12,
    });

    // A template that is in use can't be deleted
    expect(
      (await api(app, 'DELETE', `${org()}/certificate-templates/${templateId}`, token.a))
        .statusCode,
    ).toBe(409);
  });

  it('issues a certificate automatically when a course is completed, exactly once', async () => {
    for (const lesson of lessons) {
      await api(app, 'PUT', `${course()}/lessons/${lesson}/progress`, token.l, { completed: true });
    }

    const [issued] = await settle(async () => {
      const certs = await activeCerts(id.l);
      return certs.length > 0 && certs;
    });
    expect(issued?.verificationId).toMatch(ID_PATTERN);

    const mine = (await api(app, 'GET', `${org()}/me/certificates`, token.l)).json() as Cert[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: 'VALID', issuedBy: 'AUTOMATIC', learnerName: 'l' });
    learnerCert = mine[0] as Cert;
    expect(learnerCert.expiresAt).not.toBeNull(); // the course sets a 12 month validity

    const notice = await settle(async () =>
      app.prisma.notification.findFirst({ where: { userId: id.l, type: 'certificate.issued' } }),
    );
    expect(notice.title).toContain('Intro to Testing');

    // The same event delivered again must not issue a second certificate
    const event = await app.prisma.domainEvent.findFirstOrThrow({
      where: { type: 'course.completed', actorId: id.l },
    });
    await app.prisma.domainEvent.update({ where: { id: event.id }, data: { processedAt: null } });
    await settle(
      async () =>
        (await app.prisma.domainEvent.findUnique({ where: { id: event.id } }))?.processedAt,
    );
    expect(await activeCerts(id.l)).toHaveLength(1);
  });

  it('verifies certificates publicly, showing only what a verifier needs', async () => {
    const found = await publicVerify(learnerCert.verificationId);
    expect(found.statusCode).toBe(200);
    expect(found.json()).toMatchObject({
      status: 'VALID',
      learnerName: 'l',
      courseTitle: 'Intro to Testing',
      organizationName: 'Acme Academy',
    });
    expect(found.json().logoUrl).not.toBeNull();
    expect(found.body).not.toContain(emails.l);
    expect(found.body).not.toContain(id.l);

    // Case, spaces and missing dashes don't matter when typing an ID in
    const typed = learnerCert.verificationId.toLowerCase().replace(/-/g, ' ');
    expect((await publicVerify(typed)).json().verificationId).toBe(learnerCert.verificationId);

    expect((await publicVerify('AAAA-BBBB-CCCC')).statusCode).toBe(404);
  });

  it('generates a PDF for the holder and for staff, and keeps it', async () => {
    const url = `${org()}/certificates/${learnerCert.id}/pdf`;
    const first = await api(app, 'GET', url, token.l);
    expect(first.statusCode).toBe(200);
    const file = await fetch(first.json().url as string);
    expect(file.status).toBe(200);
    expect(
      Buffer.from(await file.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe('%PDF');

    const stored = await withTenant(app.prisma, orgId, (db) =>
      db.certificate.findUniqueOrThrow({ where: { id: learnerCert.id } }),
    );
    expect(stored.pdfKey).toContain(`/certificates/${learnerCert.id}.pdf`);

    expect((await api(app, 'GET', url, token.i)).statusCode).toBe(200); // staff of the course
    expect((await api(app, 'GET', url, token.m)).statusCode).toBe(404); // somebody else's certificate
    expect((await api(app, 'GET', url, token.j)).statusCode).toBe(404); // an instructor of another course
    expect(
      (await api(app, 'GET', `${org()}/certificates/${learnerCert.id}`, token.m)).statusCode,
    ).toBe(404);
  });

  it('lets instructors issue certificates by hand', async () => {
    const issue = (bearer: string, userId: string) =>
      api(app, 'POST', `${course()}/certificates`, bearer, { userId });

    expect((await issue(token.i, id.m)).statusCode).toBe(400); // not enrolled yet
    await api(app, 'POST', `${course()}/enroll`, token.m);

    expect((await issue(token.j, id.m)).statusCode).toBe(403);
    expect((await issue(token.l, id.m)).statusCode).toBe(403);
    const issued = await issue(token.i, id.m);
    expect(issued.statusCode).toBe(201);
    expect(issued.json()).toMatchObject({ issuedBy: 'MANUAL', status: 'VALID', learnerName: 'm' });
    manualCert = issued.json();
    expect((await issue(token.a, id.m)).statusCode).toBe(409); // already holds a valid one

    const list = (await certificatesOf(token.i)).json().items as Cert[];
    expect(list.map((c) => c.learnerName).sort()).toEqual(['l', 'm']);
    expect((await certificatesOf(token.l)).statusCode).toBe(403);
  });

  it('revokes a certificate, marks it everywhere, and allows reissuing', async () => {
    const revoke = (bearer: string, certId: string) =>
      api(app, 'POST', `${org()}/certificates/${certId}/revoke`, bearer, {
        reason: 'Issued in error',
      });

    // Generate the stored PDF first, so we can check it is removed
    await api(app, 'GET', `${org()}/certificates/${manualCert.id}/pdf`, token.m);

    expect((await revoke(token.l, manualCert.id)).statusCode).toBe(403);
    expect((await revoke(token.j, manualCert.id)).statusCode).toBe(403);
    expect((await revoke(token.i, manualCert.id)).statusCode).toBe(204);
    expect((await revoke(token.i, manualCert.id)).statusCode).toBe(204); // harmless to repeat

    const verified = (await publicVerify(manualCert.verificationId)).json();
    expect(verified.status).toBe('REVOKED');
    expect(verified.revokedAt).not.toBeNull();
    expect(JSON.stringify(verified)).not.toContain('Issued in error'); // the reason stays private

    const record = await withTenant(app.prisma, orgId, (db) =>
      db.certificate.findUniqueOrThrow({ where: { id: manualCert.id } }),
    );
    expect(record.pdfKey).toBeNull();

    // A revoked certificate still produces a (watermarked) PDF for the holder's records
    const pdf = await api(app, 'GET', `${org()}/certificates/${manualCert.id}/pdf`, token.m);
    expect(pdf.statusCode).toBe(200);

    // The holder is told, and a new certificate can be issued
    const notice = await settle(async () =>
      app.prisma.notification.findFirst({ where: { userId: id.m, type: 'certificate.revoked' } }),
    );
    expect(notice.title).toContain('revoked');
    const reissued = await api(app, 'POST', `${course()}/certificates`, token.i, { userId: id.m });
    expect(reissued.statusCode).toBe(201);
    expect(reissued.json().verificationId).not.toBe(manualCert.verificationId);
  });

  it('reports expired certificates as expired', async () => {
    await withTenant(app.prisma, orgId, (db) =>
      db.certificate.update({
        where: { id: learnerCert.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      }),
    );
    expect((await publicVerify(learnerCert.verificationId)).json().status).toBe('EXPIRED');
    const mine = (await api(app, 'GET', `${org()}/me/certificates`, token.l)).json() as Cert[];
    expect(mine[0]?.status).toBe('EXPIRED');
  });

  it('sweeps stale certificate files but keeps the current ones', async () => {
    const certificate = await withTenant(app.prisma, orgId, (db) =>
      db.certificate.findFirstOrThrow({ where: { userId: id.l, courseId } }),
    );
    const keptKey = certificate.pdfKey ?? '';
    expect(keptKey).toContain(`orgs/${orgId}/certificates/`);

    const staleKey = `orgs/${orgId}/certificates/${randomUUID()}.pdf`;
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const deleted: string[] = [];
    const storage: StorageService = {
      ...fakeStorage(),
      list: async () => ({
        objects: [
          { key: keptKey, lastModified: old },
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
  });

  it('keeps tenants apart', async () => {
    expect((await api(app, 'GET', `${org()}/certificate-templates`, token.o)).statusCode).toBe(404);
    expect((await api(app, 'GET', `${org()}/me/certificates`, token.o)).statusCode).toBe(404);
    // Verification is public by design: the ID is the credential
    expect((await publicVerify(learnerCert.verificationId)).statusCode).toBe(200);
  });
});
