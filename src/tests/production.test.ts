import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { productionProblems } from '../config/production-check.js';
import type { App } from './helpers.js';

const good = {
  jwtSecret: 'k3Jx9pQ2vLm8Zr5TnB7wYc1HdFgS4aUe6OiXz0Nq',
  twoFactorKey: 'h8Wd2Rt6YbVn4MkPq1LzCx9AsEg7JuFo3TiDy5Hm',
  appUrl: 'https://app.school.org',
  corsOrigins: 'https://app.school.org',
  databaseUrl: 'postgresql://lms:a@postgres/lms',
  databaseAppUrl: 'postgresql://lms_app:b@postgres/lms',
  trustProxy: 1,
};

describe('production configuration check', () => {
  it('accepts a sound configuration', () => {
    expect(productionProblems(good)).toEqual([]);
  });

  it('names every unsafe setting', () => {
    const bad = productionProblems({
      ...good,
      jwtSecret: 'dev-secret-change-me-please-0123456789',
      twoFactorKey: 'short',
      appUrl: 'http://localhost:3000',
      corsOrigins: '*',
      trustProxy: 0,
    });
    expect(bad.join('\n')).toMatch(/JWT_ACCESS_SECRET/);
    expect(bad.join('\n')).toMatch(/TWO_FACTOR_KEY/);
    expect(bad.join('\n')).toMatch(/APP_URL/);
    expect(bad.join('\n')).toMatch(/CORS_ORIGINS/);
    expect(bad.join('\n')).toMatch(/TRUST_PROXY/);
  });
});

describe('metrics endpoint', () => {
  let app: App;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('is closed without the token and open with it', async () => {
    expect((await app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer nope' },
    });
    expect(wrong.statusCode).toBe(401);

    await app.inject({ method: 'GET', url: '/health/live' });
    await app.inject({ method: 'GET', url: '/no/such/route' });

    const ok = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer test-metrics-token-1234' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toContain('text/plain');
    expect(ok.body).toContain('http_request_duration_seconds');
    expect(ok.body).toContain('route="/health/live"');
    expect(ok.body).toContain('route="unmatched"'); // unknown URLs never become labels
    expect(ok.body).toContain('queue_jobs');
    expect(ok.body).toContain('process_cpu_user_seconds_total');
  });
});
