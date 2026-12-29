import { randomUUID } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { pruneAudit } from '../jobs/handlers/prune-audit.js';
import { decryptSecret, encryptSecret } from '../modules/auth/two-factor.crypto.js';
import { api, login, PASSWORD, registerUser, type App } from './helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };

// A TOTP code for the current step, or a neighbouring one
const totpAt = (secret: string, steps = 0) =>
  new TOTP({
    secret: Secret.fromBase32(secret),
    digits: 6,
    period: 30,
    algorithm: 'SHA1',
  }).generate({
    timestamp: Date.now() + steps * 30_000,
  });

describe('secret encryption', () => {
  it('round-trips, never repeats, and detects tampering', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(a)).toBe('JBSWY3DPEHPK3PXP');
    expect(encryptSecret('JBSWY3DPEHPK3PXP')).not.toBe(a);
    const parts = a.split('.');
    parts[2] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
});

describe('security hardening', () => {
  let app: App;
  const run = randomUUID().slice(0, 8);
  const email = (name: string) => `${name}-${run}@example.com`;
  const created: string[] = [];
  const orgIds: string[] = [];

  const newUser = async (name: string) => {
    created.push(email(name));
    return { email: email(name), ...(await registerUser(app, email(name), name)) };
  };
  const twoFactorStep = (challengeToken: string, factor: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/2fa',
      payload: { challengeToken, ...factor },
    });
  const challenge = async (address: string) => {
    const res = await login(app, address);
    expect(res.json().twoFactorRequired).toBe(true);
    return res.json().challengeToken as string;
  };
  // Audit rows with no organization are invisible to the app. The prune flag lets a test read them.
  const platformAudit = (actorId: string) =>
    app.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.audit_prune', 'on', true)`;
      return tx.auditLog.findMany({ where: { actorId }, orderBy: { id: 'asc' } });
    });

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await app.prisma.domainEvent.deleteMany({ where: { actorId: { in: await userIds() } } });
    await app.prisma.user.deleteMany({ where: { email: { in: created } } });
    await app.close();
  });
  const userIds = async () =>
    (
      await app.prisma.user.findMany({ where: { email: { in: created } }, select: { id: true } })
    ).map((u) => u.id);

  it('sets strict headers on API responses', async () => {
    const health = await app.inject({ method: 'GET', url: '/health/live' });
    expect(health.headers['content-security-policy']).toContain("default-src 'none'");
    expect(health.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['permissions-policy']).toContain('camera=()');
    expect(health.headers['x-powered-by']).toBeUndefined();

    const api401 = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(api401.headers['cache-control']).toBe('no-store');
  });

  it('locks an account after repeated failures, even for the right password, and the same for unknown emails', async () => {
    const u = await newUser('locked');
    const ghost = email('ghost');

    for (let i = 0; i < 5; i++) {
      expect((await login(app, u.email, 'wrong-password-1')).statusCode).toBe(401);
      expect((await login(app, ghost, 'wrong-password-1')).statusCode).toBe(401);
    }

    const locked = await login(app, u.email, PASSWORD);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe('ACCOUNT_LOCKED');
    expect((await login(app, ghost, PASSWORD)).json().error.code).toBe('ACCOUNT_LOCKED');

    // The real owner is told, and the lock is on the record
    const audit = await platformAudit(u.id);
    expect(audit.map((a) => a.action)).toContain('auth.login_locked');
    expect(
      await app.prisma.domainEvent.count({ where: { type: 'account.locked', actorId: u.id } }),
    ).toBe(1);

    await app.redis.del(`login:lock:${u.email}`);
    expect((await login(app, u.email, PASSWORD)).statusCode).toBe(200);
    // A successful sign-in cleared the counter, so one more slip does not re-lock
    expect((await login(app, u.email, 'wrong-password-1')).statusCode).toBe(401);
  });

  it('runs the full two-factor lifecycle', async () => {
    const u = await newUser('twofa');
    const call = (method: 'GET' | 'POST', path: string, body?: object, token = u.accessToken) =>
      api(app, method, `/users/me/2fa${path}`, token, body);

    expect((await call('GET', '')).json()).toEqual({ enabled: false, recoveryCodesRemaining: 0 });

    // Setup needs the password
    const wrong = await call('POST', '/setup', { password: 'wrong-password-1' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('INVALID_PASSWORD');

    const setup = await call('POST', '/setup', { password: PASSWORD });
    expect(setup.statusCode).toBe(200);
    expect(setup.json().otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect(setup.json().qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const secret = setup.json().secret as string;

    // Until confirmed, signing in is unchanged
    expect((await login(app, u.email)).json().accessToken).toBeDefined();

    expect((await call('POST', '/enable', { code: '000000' })).statusCode).toBe(400);
    const enabled = await call('POST', '/enable', { code: totpAt(secret) });
    expect(enabled.statusCode).toBe(200);
    const codes = enabled.json().recoveryCodes as string[];
    expect(codes).toHaveLength(10);
    expect((await call('GET', '')).json()).toEqual({ enabled: true, recoveryCodesRemaining: 10 });
    expect((await api(app, 'GET', '/users/me', u.accessToken)).json().twoFactorEnabled).toBe(true);

    // Signing in now returns a challenge, never tokens
    const first = await login(app, u.email);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ twoFactorRequired: true });
    expect(first.json().accessToken).toBeUndefined();

    expect((await twoFactorStep(first.json().challengeToken, { code: '000000' })).statusCode).toBe(
      401,
    );

    // The code that just enabled 2FA cannot be reused, so use the next step's code
    const next = totpAt(secret, 1);
    const ok = await twoFactorStep(first.json().challengeToken, { code: next });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.email).toBe(u.email);
    const session = ok.json().accessToken as string;
    expect((await api(app, 'GET', '/auth/me', session)).statusCode).toBe(200);

    // Replay: an accepted code is dead, even inside its window
    expect((await twoFactorStep(await challenge(u.email), { code: next })).statusCode).toBe(401);

    // Recovery codes work once
    const viaRecovery = await twoFactorStep(await challenge(u.email), { recoveryCode: codes[0] });
    expect(viaRecovery.statusCode).toBe(200);
    expect(
      (await twoFactorStep(await challenge(u.email), { recoveryCode: codes[0] })).statusCode,
    ).toBe(401);
    expect((await call('GET', '', undefined, session)).json().recoveryCodesRemaining).toBe(9);

    // A challenge allows three wrong guesses, then even a valid recovery code is refused
    const doomed = await challenge(u.email);
    for (let i = 0; i < 3; i++)
      expect((await twoFactorStep(doomed, { code: '000000' })).statusCode).toBe(401);
    expect((await twoFactorStep(doomed, { recoveryCode: codes[1] })).statusCode).toBe(401);

    // Those failures added up to a lock: it holds, and is the lockout from before
    expect((await login(app, u.email)).json().error.code).toBe('ACCOUNT_LOCKED');
    await app.redis.del(`login:lock:${u.email}`);

    // Turning it off needs the password and a valid second factor
    expect(
      (await call('POST', '/disable', { password: PASSWORD, code: '000000' }, session)).statusCode,
    ).toBe(400);
    expect(
      (
        await call(
          'POST',
          '/disable',
          { password: 'wrong-password-1', recoveryCode: codes[1] },
          session,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/disable', { password: PASSWORD, recoveryCode: codes[1] }, session))
        .statusCode,
    ).toBe(204);

    const plain = await login(app, u.email);
    expect(plain.json().accessToken).toBeDefined();
    expect((await call('GET', '', undefined, plain.json().accessToken)).json().enabled).toBe(false);

    const actions = (await platformAudit(u.id)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'auth.2fa_enabled',
        'auth.2fa_disabled',
        'auth.2fa_recovery_used',
        'auth.login',
      ]),
    );
    expect(
      await app.prisma.domainEvent.count({ where: { type: 'account.2fa_enabled', actorId: u.id } }),
    ).toBe(1);
  });

  it('keeps an audit log that only the right admins can read, and nobody can edit', async () => {
    const owner = await newUser('owner');
    const learner = await newUser('learner');
    const outsider = await newUser('outsider');
    const slug = `audit-${run}`;
    const org = (
      await api(app, 'POST', '/orgs', owner.accessToken, { name: 'Audited', slug })
    ).json().id as string;
    orgIds.push(org);

    await api(app, 'POST', `/orgs/${org}/members`, owner.accessToken, {
      email: learner.email,
      role: 'LEARNER',
    });
    await api(app, 'PATCH', `/orgs/${org}/members/${learner.id}`, owner.accessToken, {
      role: 'INSTRUCTOR',
    });
    await api(app, 'DELETE', `/orgs/${org}/members/${learner.id}`, owner.accessToken);

    const log = await api(app, 'GET', `/orgs/${org}/audit-log`, owner.accessToken);
    expect(log.statusCode).toBe(200);
    const items = log.json().items as {
      action: string;
      actorId: string;
      actorName: string;
      targetId: string;
    }[];
    expect(items.map((i) => i.action)).toEqual([
      'member.removed',
      'member.role_changed',
      'member.added',
    ]); // newest first
    expect(items[2]).toMatchObject({ actorId: owner.id, actorName: 'owner', targetId: learner.id });

    const filtered = await api(
      app,
      'GET',
      `/orgs/${org}/audit-log?action=member.added`,
      owner.accessToken,
    );
    expect(filtered.json().items).toHaveLength(1);
    const paged = await api(app, 'GET', `/orgs/${org}/audit-log?limit=2`, owner.accessToken);
    expect(paged.json().items).toHaveLength(2);
    expect(paged.json().nextCursor).not.toBeNull();

    // Not a member: 404. A member without the permission: 403.
    expect((await api(app, 'GET', `/orgs/${org}/audit-log`, outsider.accessToken)).statusCode).toBe(
      404,
    );
    await api(app, 'POST', `/orgs/${org}/members`, owner.accessToken, {
      email: outsider.email,
      role: 'LEARNER',
    });
    expect((await api(app, 'GET', `/orgs/${org}/audit-log`, outsider.accessToken)).statusCode).toBe(
      403,
    );

    // The database refuses edits and early deletes, even from the app's own role
    await expect(
      app.prisma.auditLog.updateMany({ data: { action: 'tampered' } }),
    ).resolves.toMatchObject({ count: 0 });
    await expect(app.prisma.auditLog.deleteMany({})).resolves.toMatchObject({ count: 0 });
    expect(
      (await api(app, 'GET', `/orgs/${org}/audit-log`, owner.accessToken)).json().items.length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('prunes only audit rows older than the retention period', async () => {
    const owner = await newUser('pruner');
    const slug = `prune-${run}`;
    const org = (await api(app, 'POST', '/orgs', owner.accessToken, { name: 'Prune', slug })).json()
      .id as string;
    orgIds.push(org);

    await app.prisma.auditLog.createMany({
      data: [
        {
          orgId: org,
          actorId: owner.id,
          action: 'member.added',
          createdAt: new Date(Date.now() - 500 * 86_400_000),
        },
        { orgId: org, actorId: owner.id, action: 'member.removed' },
      ],
    });
    await pruneAudit({ prisma: app.prisma, log: quietLog });

    const left = (await api(app, 'GET', `/orgs/${org}/audit-log`, owner.accessToken)).json()
      .items as { action: string }[];
    expect(left.map((i) => i.action)).toEqual(['member.removed']);
  });
});
