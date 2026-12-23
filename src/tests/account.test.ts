import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { MemoryJobs } from '../infra/queue/queues.js';
import { sendEmailChange } from '../jobs/handlers/send-email-change.js';
import {
  api,
  fakeMailer,
  jobContext,
  login,
  multipartBody,
  PASSWORD,
  registerUser,
  type App,
} from './helpers.js';

type Session = { id: string; current: boolean; userAgent: string | null };

describe('account settings', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const email = (name: string) => `${name}-${run}@example.com`;
  const created: string[] = []; // every address used, for cleanup

  const newUser = async (name: string) => {
    const address = email(name);
    created.push(address);
    return { email: address, ...(await registerUser(app, address, name)) };
  };

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.prisma.user.deleteMany({ where: { email: { in: created } } });
    await app.close();
  });

  it('reads and updates the profile', async () => {
    const u = await newUser('profile');

    const before = await api(app, 'GET', '/users/me', u.accessToken);
    expect(before.json()).toMatchObject({
      timezone: 'UTC',
      locale: 'en',
      theme: 'SYSTEM',
      avatarUrl: null,
    });

    const res = await api(app, 'PATCH', '/users/me', u.accessToken, {
      name: 'Renamed',
      bio: 'Hello there',
      timezone: 'Europe/Paris',
      theme: 'DARK',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Renamed',
      bio: 'Hello there',
      timezone: 'Europe/Paris',
      theme: 'DARK',
    });

    const badZone = await api(app, 'PATCH', '/users/me', u.accessToken, {
      timezone: 'Mars/Olympus',
    });
    expect(badZone.statusCode).toBe(400);
    expect((await api(app, 'PATCH', '/users/me', u.accessToken, {})).statusCode).toBe(400);
  });

  it('stores a re-encoded avatar and rejects anything that is not a real image', async () => {
    const u = await newUser('avatar');
    const upload = async (content: Buffer, filename: string, type: string) => {
      const body = await multipartBody(content, filename, type);
      return app.inject({
        method: 'PUT',
        url: '/api/v1/users/me/avatar',
        headers: { authorization: `Bearer ${u.accessToken}`, 'content-type': body.contentType },
        payload: body.payload,
      });
    };

    const png = await sharp({
      create: { width: 600, height: 400, channels: 3, background: '#3366ff' },
    })
      .png()
      .toBuffer();
    const ok = await upload(png, 'me.png', 'image/png');
    expect(ok.statusCode).toBe(200);

    const url = ok.json().avatarUrl as string;
    const file = await fetch(url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/webp');
    const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([256, 256]);

    // Claimed to be a PNG, but it isn't
    expect((await upload(Buffer.from('just text'), 'x.png', 'image/png')).statusCode).toBe(400);
    // SVG can carry scripts, so it is refused outright
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    expect((await upload(svg, 'x.svg', 'image/svg+xml')).statusCode).toBe(400);

    expect((await api(app, 'DELETE', '/users/me/avatar', u.accessToken)).statusCode).toBe(204);
    expect((await api(app, 'GET', '/users/me', u.accessToken)).json().avatarUrl).toBeNull();
    expect((await fetch(url)).status).toBe(404); // the stored file is gone too
  });

  it('changes the password and signs out only the other sessions', async () => {
    const u = await newUser('password');
    const otherDevice = (await login(app, u.email)).json();
    const next = 'another-password-1';

    const wrong = await api(app, 'POST', '/users/me/password', u.accessToken, {
      currentPassword: 'definitely-wrong',
      newPassword: next,
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('INVALID_PASSWORD');

    const same = await api(app, 'POST', '/users/me/password', u.accessToken, {
      currentPassword: PASSWORD,
      newPassword: PASSWORD,
    });
    expect(same.statusCode).toBe(400);

    const ok = await api(app, 'POST', '/users/me/password', u.accessToken, {
      currentPassword: PASSWORD,
      newPassword: next,
    });
    expect(ok.statusCode).toBe(204);

    expect((await api(app, 'GET', '/users/me', u.accessToken)).statusCode).toBe(200);
    expect((await api(app, 'GET', '/users/me', otherDevice.accessToken)).statusCode).toBe(401);
    expect((await login(app, u.email, PASSWORD)).statusCode).toBe(401);
    expect((await login(app, u.email, next)).statusCode).toBe(200);
  });

  it('lists and revokes sessions', async () => {
    const u = await newUser('sessions');
    const phone = (await login(app, u.email, PASSWORD, 'PhoneApp/2.0')).json();

    const list = await api(app, 'GET', '/users/me/sessions', u.accessToken);
    const sessions = list.json() as Session[];
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);

    const phoneSession = sessions.find((s) => s.userAgent === 'PhoneApp/2.0');
    expect(phoneSession).toBeDefined();
    const revoke = await api(
      app,
      'DELETE',
      `/users/me/sessions/${phoneSession?.id}`,
      u.accessToken,
    );
    expect(revoke.statusCode).toBe(204);
    expect((await api(app, 'GET', '/users/me', phone.accessToken)).statusCode).toBe(401);

    const unknown = await api(app, 'DELETE', `/users/me/sessions/${randomUUID()}`, u.accessToken);
    expect(unknown.statusCode).toBe(404);

    // "Sign out everywhere else" keeps only the current session
    await login(app, u.email);
    await login(app, u.email);
    expect((await api(app, 'DELETE', '/users/me/sessions', u.accessToken)).statusCode).toBe(204);
    const after = (await api(app, 'GET', '/users/me/sessions', u.accessToken)).json() as Session[];
    expect(after).toHaveLength(1);
    expect(after[0]?.current).toBe(true);
  });

  it('changes the email address through a link sent to the new address', async () => {
    const u = await newUser('emailchange');
    const taken = await newUser('taken');
    const newEmail = email('brandnew');
    created.push(newEmail);
    const { sent, mailer } = fakeMailer();
    const confirm = (token: string) =>
      app.inject({ method: 'POST', url: '/api/v1/auth/confirm-email-change', payload: { token } });

    const wrongPassword = await api(app, 'POST', '/users/me/email', u.accessToken, {
      newEmail,
      password: 'wrong-password-1',
    });
    expect(wrongPassword.statusCode).toBe(400);

    const inUse = await api(app, 'POST', '/users/me/email', u.accessToken, {
      newEmail: taken.email,
      password: PASSWORD,
    });
    expect(inUse.statusCode).toBe(409);

    const request = await api(app, 'POST', '/users/me/email', u.accessToken, {
      newEmail,
      password: PASSWORD,
    });
    expect(request.statusCode).toBe(202);
    expect((app.jobs as MemoryJobs).calls).toContainEqual({
      name: 'email-change',
      data: { userId: u.id, newEmail },
    });

    await sendEmailChange(jobContext(app, mailer), { userId: u.id, newEmail });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(newEmail);
    const token = decodeURIComponent(
      /token=([A-Za-z0-9_%-]+)/.exec(sent[0]?.text ?? '')?.[1] ?? '',
    );

    expect((await confirm(token)).statusCode).toBe(204);
    expect((await login(app, u.email)).statusCode).toBe(401);
    expect((await login(app, newEmail)).statusCode).toBe(200);
    expect((await api(app, 'GET', '/users/me', u.accessToken)).statusCode).toBe(401);
    expect((await confirm(token)).statusCode).toBe(400); // single use
  });

  it('deletes an account with its solo organizations, but protects shared ones', async () => {
    const d = await newUser('deleter');
    const e = await newUser('colleague');
    const deleteAccount = (password: string) =>
      api(app, 'POST', '/users/me/delete-account', d.accessToken, { password });

    const solo = (
      await api(app, 'POST', '/orgs', d.accessToken, { name: 'Solo', slug: `solo-${run}` })
    ).json().id as string;
    const shared = (
      await api(app, 'POST', '/orgs', d.accessToken, { name: 'Shared', slug: `shared-${run}` })
    ).json().id as string;
    await api(app, 'POST', `/orgs/${shared}/members`, d.accessToken, {
      email: e.email,
      role: 'ADMIN',
    });

    expect((await deleteAccount('wrong-password-1')).statusCode).toBe(400);

    // Only owner of an organization that has other members: blocked
    expect((await deleteAccount(PASSWORD)).statusCode).toBe(409);

    // Hand over ownership, and deletion goes through
    await api(app, 'PATCH', `/orgs/${shared}/members/${e.id}`, d.accessToken, { role: 'OWNER' });
    expect((await deleteAccount(PASSWORD)).statusCode).toBe(204);

    expect((await login(app, d.email)).statusCode).toBe(401);
    expect((await api(app, 'GET', '/users/me', d.accessToken)).statusCode).toBe(401);
    expect(await app.prisma.organization.findUnique({ where: { id: solo } })).toBeNull();
    expect(await app.prisma.organization.findUnique({ where: { id: shared } })).not.toBeNull();

    await app.prisma.organization.deleteMany({ where: { id: shared } });
  });
});
